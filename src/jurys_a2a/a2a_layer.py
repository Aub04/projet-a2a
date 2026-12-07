"""Couche A2A (a2a-sdk 1.3.0, spécification A2A 1.0).

Chaque agent est un serveur A2A : une application Starlette qui publie sa carte d'agent sur
`/.well-known/agent-card.json` et reçoit des messages JSON-RPC (`SendMessage`). Le contenu des messages est un
`DataPart` JSON `{type, de, a, contenu}`. La réponse est un Message A2A direct (pas de tâche longue).

Deux transports, avec exactement les mêmes objets Message A2A :
- `HttpTransport` : vrai client A2A sur HTTP vers les serveurs des autres agents (démo, campagne) ;
- `MemoireTransport` : appel direct du gestionnaire (tests unitaires rapides).
Chaque requête et chaque réponse est journalisée dans le Bus (événement `message`).
"""

from __future__ import annotations

import asyncio
import contextlib
import itertools
from typing import Any, Awaitable, Callable

import httpx
import uvicorn
from a2a.client import ClientConfig, create_client
from a2a.helpers.proto_helpers import get_data_parts, new_data_message
from a2a.server.agent_execution import AgentExecutor, RequestContext
from a2a.server.events import EventQueue
from a2a.server.request_handlers import DefaultRequestHandler
from a2a.server.routes import create_agent_card_routes, create_jsonrpc_routes
from a2a.server.tasks import InMemoryTaskStore
from a2a.types import AgentCapabilities, AgentCard, AgentInterface, AgentSkill, Role, SendMessageRequest
from a2a.utils.constants import AGENT_CARD_WELL_KNOWN_PATH
from starlette.applications import Starlette

from jurys_a2a.bus import Bus

Handler = Callable[[dict[str, Any]], Awaitable[dict[str, Any]]]
HOTE = "127.0.0.1"


def carte(nom: str, description: str, url: str, competences: list[tuple[str, str, str]]) -> AgentCard:
    return AgentCard(
        name=nom,
        description=description,
        version="2.0.0",
        supported_interfaces=[AgentInterface(url=url, protocol_binding="JSONRPC", protocol_version="1.0")],
        capabilities=AgentCapabilities(streaming=False, push_notifications=False),
        default_input_modes=["application/json"],
        default_output_modes=["application/json"],
        skills=[AgentSkill(id=i, name=n, description=d, tags=["jurys", "planification"],
                           input_modes=["application/json"], output_modes=["application/json"])
                for i, n, d in competences],
    )


def _entiers(x: Any) -> Any:
    """google.protobuf.Value stocke les nombres en double : 3 revient en 3.0. On rétablit les entiers."""
    if isinstance(x, float) and x.is_integer():
        return int(x)
    if isinstance(x, dict):
        return {k: _entiers(v) for k, v in x.items()}
    if isinstance(x, list):
        return [_entiers(v) for v in x]
    return x


def contenu_de(message) -> dict[str, Any]:
    data = get_data_parts(message.parts) if message is not None else []
    return _entiers(data[0]) if data else {}


class _Executeur(AgentExecutor):
    def __init__(self, handler: Handler):
        self.handler = handler

    async def execute(self, context: RequestContext, event_queue: EventQueue) -> None:
        reponse = await self.handler(contenu_de(context.message))
        await event_queue.enqueue_event(new_data_message(reponse, context_id=context.context_id))

    async def cancel(self, context: RequestContext, event_queue: EventQueue) -> None:  # pragma: no cover
        raise NotImplementedError


def application(card: AgentCard, handler: Handler) -> Starlette:
    rh = DefaultRequestHandler(agent_executor=_Executeur(handler), task_store=InMemoryTaskStore(), agent_card=card)
    return Starlette(routes=create_agent_card_routes(card) + create_jsonrpc_routes(rh, rpc_url="/"))


def enveloppe(type_: str, de: str, a: str, contenu: dict | None = None) -> dict[str, Any]:
    return {"type": type_, "de": de, "a": a, "contenu": contenu or {}}


ResumeFn = Callable[[dict[str, Any]], str]


class Transport:
    def __init__(self, bus: Bus, resume: ResumeFn):
        self.bus = bus
        self.resume = resume
        self._ids = itertools.count(1)

    async def _livrer(self, a: str, payload: dict) -> dict:
        raise NotImplementedError

    async def envoyer(self, de: str, a: str, type_: str, contenu: dict | None = None, compte: bool = True) -> dict:
        payload = enveloppe(type_, de, a, contenu)
        mid = f"m{next(self._ids)}"
        self.bus.emit("message", id=mid, de=de, a=a, type=type_, contenu=payload["contenu"], resume=self.resume(payload),
                      reponse_a=None, compte=compte)
        reponse = await self._livrer(a, payload)
        rid = f"m{next(self._ids)}"
        self.bus.emit("message", id=rid, de=reponse.get("de", a), a=de, type=reponse.get("type", "?"),
                      contenu=reponse.get("contenu", {}), resume=self.resume(reponse), reponse_a=mid, compte=compte)
        return reponse

    async def fermer(self) -> None:
        pass


class MemoireTransport(Transport):
    def __init__(self, bus: Bus, resume: ResumeFn, handlers: dict[str, Handler] | None = None):
        super().__init__(bus, resume)
        self.handlers: dict[str, Handler] = handlers or {}

    async def _livrer(self, a: str, payload: dict) -> dict:
        msg = new_data_message(payload, role=Role.ROLE_USER)  # mêmes objets que sur le réseau
        await asyncio.sleep(0)
        reponse = await self.handlers[a](contenu_de(msg))
        return contenu_de(new_data_message(reponse))


class HttpTransport(Transport):
    def __init__(self, bus: Bus, resume: ResumeFn, urls: dict[str, str]):
        super().__init__(bus, resume)
        self.urls = urls
        # Pas de connexion réutilisée (keep-alive) : sous Windows, réutiliser une connexion restée inactive pendant
        # une longue décision du LLM peut tomber au moment où le serveur la ferme (« Network communication error »
        # vu dans la campagne du 06/12). Une connexion locale neuve par message coûte moins d'une milliseconde.
        self.http = httpx.AsyncClient(timeout=httpx.Timeout(None),
                                      limits=httpx.Limits(max_connections=200, max_keepalive_connections=0))
        self._clients: dict[str, Any] = {}
        self._verrou = asyncio.Lock()

    async def _client(self, a: str):
        async with self._verrou:
            if a not in self._clients:
                self._clients[a] = await create_client(self.urls[a], client_config=ClientConfig(streaming=False, httpx_client=self.http))
            return self._clients[a]

    async def _livrer(self, a: str, payload: dict) -> dict:
        client = await self._client(a)
        req = SendMessageRequest(message=new_data_message(payload, role=Role.ROLE_USER))
        async for rep in client.send_message(req):
            if rep.HasField("message"):
                return contenu_de(rep.message)
        raise RuntimeError(f"pas de réponse de {a}")

    async def fermer(self) -> None:
        await self.http.aclose()


class Serveurs:
    """Démarre les serveurs A2A (uvicorn) dans la boucle courante et attend que chacun publie sa carte."""

    def __init__(self):
        self.serveurs: list[uvicorn.Server] = []
        self.taches: list[asyncio.Task] = []

    async def demarrer(self, apps: dict[int, Starlette], delai: float = 20) -> None:
        for port, app in apps.items():
            s = uvicorn.Server(uvicorn.Config(app, host=HOTE, port=port, log_level="warning", lifespan="off",
                                              timeout_graceful_shutdown=2))  # arrêt : 2 s puis on coupe
            s.install_signal_handlers = lambda: None  # type: ignore[method-assign]
            self.serveurs.append(s)
            self.taches.append(asyncio.create_task(s.serve()))
        async with httpx.AsyncClient() as http:
            for port in apps:
                fin = asyncio.get_running_loop().time() + delai
                while True:
                    with contextlib.suppress(httpx.HTTPError):
                        r = await http.get(f"http://{HOTE}:{port}{AGENT_CARD_WELL_KNOWN_PATH}")
                        if r.status_code == 200:
                            break
                    if asyncio.get_running_loop().time() > fin:
                        raise TimeoutError(f"le serveur A2A du port {port} ne répond pas (port déjà utilisé ?)")
                    await asyncio.sleep(0.05)

    async def arreter(self) -> None:
        for s in self.serveurs:
            s.should_exit = True
        with contextlib.suppress(Exception):
            await asyncio.wait_for(asyncio.gather(*self.taches, return_exceptions=True), 10)
