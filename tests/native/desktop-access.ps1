# Acts on tests/native/desktop-access.tsx from outside, as an accessibility tool and as a user of Windows:
# through UI Automation, and with input events of the system. Windows PowerShell has all that it needs.
#
#   powershell -File desktop-access.ps1 <ludic-desktop.exe> <desktop-access.js>
param([string]$Program, [string]$Bundle)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
Add-Type -TypeDefinition @'
using System;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Runtime.InteropServices;
public static class Input {
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, int x, int y, int data, UIntPtr extra);
  [DllImport("user32.dll")] static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint kind);
  public static void Move(int x, int y) { SetCursorPos(x, y); mouse_event(1, 0, 0, 0, UIntPtr.Zero); }
  public static void Click() { mouse_event(2, 0, 0, 0, UIntPtr.Zero); mouse_event(4, 0, 0, 0, UIntPtr.Zero); }
  public static void Wheel(int notches) { mouse_event(0x800, 0, 0, notches * 120, UIntPtr.Zero); }
  public static void Key(byte key) {
    byte scan = (byte)MapVirtualKey(key, 0);
    keybd_event(key, scan, 0, UIntPtr.Zero);
    keybd_event(key, scan, 2, UIntPtr.Zero);
  }
}
/** Lines of a program's output, which arrive on threads that PowerShell cannot use. */
public class Listener {
  public readonly ConcurrentQueue<string> Lines = new ConcurrentQueue<string>();
  public Listener(Process process) {
    process.OutputDataReceived += (sender, line) => { if (line.Data != null) Lines.Enqueue(line.Data); };
    process.ErrorDataReceived += (sender, line) => { if (line.Data != null) Lines.Enqueue("error: " + line.Data); };
  }
}
'@
# Per monitor, as the host: otherwise Windows would give both other coordinates.
[void][Input]::SetProcessDpiAwarenessContext([IntPtr]-4)
$limit = 15

function Said { , @($listener.Lines.ToArray()) }
function Check([bool]$passed, [string]$what) {
  if (-not $passed) { throw "Expected $what. The application said: $((Said) -join ' | ')" }
}
function Wait([string]$what, [scriptblock]$done) {
  $end = (Get-Date).AddSeconds($limit)
  while ((Get-Date) -lt $end) {
    $result = $null
    # An element can go while it is read.
    try { $result = & $done } catch [System.Windows.Automation.ElementNotAvailableException] { }
    if ($result) { return $result }
    Start-Sleep -Milliseconds 50
  }
  Check $false $what
}
function Heard([string]$line, [int]$times = 1) {
  [void](Wait "$line, $times times" { @((Said) | Where-Object { $_ -ceq $line }).Count -ge $times })
}
function Find([string]$name) {
  $wanted = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, $name)
  try { Wait "an element $name" { $top.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $wanted) } }
  catch {
    $all = $top.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    throw "$_ It has: $(@($all | ForEach-Object { "$($_.Current.ControlType.ProgrammaticName) '$($_.Current.Name)'" }) -join ', ')"
  }
}
function Pattern($element, $pattern) { $element.GetCurrentPattern($pattern::Pattern) }
function Click([string]$name) {
  $box = (Find $name).Current.BoundingRectangle
  Check ($box.Width -gt 0 -and $box.Height -gt 0) "a place for $name"
  [Input]::Move([int]($box.X + $box.Width / 2), [int]($box.Y + $box.Height / 2))
  [Input]::Click()
}
function Keys([string]$letters) { foreach ($each in $letters.ToUpperInvariant().ToCharArray()) { [Input]::Key([byte]$each) } }

$invoke = [System.Windows.Automation.InvokePattern]
$toggle = [System.Windows.Automation.TogglePattern]
$range = [System.Windows.Automation.RangeValuePattern]
$text = [System.Windows.Automation.ValuePattern]
$types = [System.Windows.Automation.ControlType]

$start = New-Object System.Diagnostics.ProcessStartInfo($Program, "`"$Bundle`"")
$start.UseShellExecute = $false
$start.RedirectStandardOutput = $true
$start.RedirectStandardError = $true
$application = New-Object System.Diagnostics.Process
$application.StartInfo = $start
$listener = New-Object Listener($application)
[void]$application.Start()
$application.BeginOutputReadLine()
$application.BeginErrorReadLine()
try {
  Heard 'ready'
  $window = Wait 'the window' { $application.Refresh(); $application.MainWindowHandle }
  $top = [System.Windows.Automation.AutomationElement]::FromHandle($window)

  # As an accessibility tool.
  $button = Find 'Press'
  Check ($button.Current.ControlType -eq $types::Button) 'a button'
  (Pattern $button $invoke).Invoke()
  Heard 'pressed'
  Check (-not (Find 'Off').Current.IsEnabled) 'a disabled button'
  $switch = Pattern (Find 'Wind') $toggle
  Check ($switch.Current.ToggleState -eq 'Off') 'a switch that is off'
  $switch.Toggle()
  Heard 'wind true'
  [void](Wait 'the switch on' { $switch.Current.ToggleState -eq 'On' })
  $slider = Pattern (Find 'Level') $range
  Check ($slider.Current.Minimum -eq 0 -and $slider.Current.Maximum -eq 10 -and $slider.Current.Value -eq 3) 'a slider from 0 to 10 at 3'
  $slider.SetValue(9)
  Heard 'level 4'
  [void](Wait "the slider's value" { $slider.Current.Value -eq 4 })
  $name = Find 'Name'
  Check ($name.Current.ControlType -eq $types::Edit) 'a text field'
  (Pattern $name $text).SetValue('ada')
  Heard 'name ada'

  # As a user.
  [void][Input]::SetForegroundWindow($window)
  [void](Wait 'the window in front' { [Input]::GetForegroundWindow() -eq $window })
  Click 'Press'
  Heard 'pressed' 2
  Click 'Name'
  [void](Wait "the field's focus" { (Find 'Name').Current.HasKeyboardFocus })
  [Input]::Key(0x23) # End
  Keys ' l'
  Heard 'name ada l'
  [Input]::Key(9) # Tab
  [void](Wait 'the focus in the notes' { (Find 'Notes').Current.HasKeyboardFocus })
  Keys 'a'
  [Input]::Key(13) # Enter
  Keys 'b'
  Heard 'notes "a\nb"'
  # It is full now.
  Keys 'c'
  Click 'Wind'
  Heard 'wind false'
  Check (@((Said) | Where-Object { $_.StartsWith('notes ') })[-1] -ceq 'notes "a\nb"') 'no more than three characters'
  # A press leaves the focus with the canvas. Tab goes to the first control from there, which takes keys too.
  [Input]::Key(9)
  [void](Wait "the button's focus" { (Find 'Press').Current.HasKeyboardFocus })
  Keys ' '
  Heard 'pressed' 3
  $box = (Find 'Rows').Current.BoundingRectangle
  [Input]::Move([int]($box.X + $box.Width / 2), [int]($box.Y + $box.Height / 2))
  [Input]::Wheel(-1)
  [void](Wait 'the rows scroll' { (Said) | Where-Object { $_.StartsWith('scrolled ') } })
  [void]$application.CloseMainWindow()
  Check ($application.WaitForExit($limit * 1000)) 'an end after the window is closed'
  Check ($application.ExitCode -eq 0) "a clean end and not $($application.ExitCode)"
} finally {
  if (-not $application.HasExited) { $application.Kill() }
}
Write-Output "Accessibility tools and a user's input reach the application."
