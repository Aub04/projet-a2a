# Met à jour le sommaire du rapport avec Word et exporte un PDF à côté : powershell -File finaliser.ps1
$ici = Split-Path -Parent $MyInvocation.MyCommand.Path
$src = Join-Path $ici "Rapport_projet_A2A.docx"
$w = New-Object -ComObject Word.Application
$w.Visible = $false; $w.DisplayAlerts = 0
try {
  $d = $w.Documents.Open($src, $false, $false)
  foreach ($t in $d.TablesOfContents) { $t.Update() }
  $d.Save()
  $d.SaveAs2((Join-Path $ici "Rapport_projet_A2A.pdf"), 17)
  "pages : $($d.ComputeStatistics(2))"
  $d.Close($false)
} finally { $w.Quit() }
