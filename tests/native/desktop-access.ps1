# Acts on tests/native/desktop-access.tsx from outside, as an accessibility tool and as a user of Windows:
# through UI Automation, and with input events of the system. Windows PowerShell has all that it needs. It uses the
# COM interfaces of UI Automation, as screen readers do: .NET's own client does not know Windows' text fields here.
#
#   powershell -File desktop-access.ps1 <ludic-desktop.exe> <desktop-access.js>
param([string]$Program, [string]$Bundle)
$ErrorActionPreference = 'Stop'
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
  public static void Down() { mouse_event(2, 0, 0, 0, UIntPtr.Zero); }
  public static void Up() { mouse_event(4, 0, 0, 0, UIntPtr.Zero); }
  public static void Click() { Down(); Up(); }
  [DllImport("user32.dll")] static extern IntPtr SendMessageW(IntPtr window, uint message, IntPtr wide, IntPtr narrow);
  /** As Windows does before it shows a dialog. The window lets go of the mouse. */
  public static void Interrupt(IntPtr window) { SendMessageW(window, 0x1f, IntPtr.Zero, IntPtr.Zero); }
  /** What an input method tells a field before its first letter and after its last. */
  public static void Compose(IntPtr field, bool begins) {
    SendMessageW(field, begins ? 0x10du : 0x10eu, IntPtr.Zero, IntPtr.Zero);
  }
  public static void Wheel(int notches) { mouse_event(0x800, 0, 0, notches * 120, UIntPtr.Zero); }
  public static void Key(byte key) {
    byte scan = (byte)MapVirtualKey(key, 0);
    keybd_event(key, scan, 0, UIntPtr.Zero);
    keybd_event(key, scan, 2, UIntPtr.Zero);
  }
  /** A key while another is held. The arrows and their neighbors need the flag that tells them from the number pad. */
  public static void Hold(byte held, byte key) {
    uint far = key >= 0x21 && key <= 0x28 ? 1u : 0u;
    keybd_event(held, (byte)MapVirtualKey(held, 0), 0, UIntPtr.Zero);
    keybd_event(key, (byte)MapVirtualKey(key, 0), far, UIntPtr.Zero);
    keybd_event(key, (byte)MapVirtualKey(key, 0), far | 2, UIntPtr.Zero);
    keybd_event(held, (byte)MapVirtualKey(held, 0), 2, UIntPtr.Zero);
  }
  [StructLayout(LayoutKind.Explicit, Size = 40)]
  struct Event {
    [FieldOffset(0)] public uint type;
    [FieldOffset(10)] public ushort letter;
    [FieldOffset(12)] public uint flags;
  }
  [DllImport("user32.dll")] static extern uint SendInput(uint count, Event[] events, int size);
  /** Letters that no key has, as the emoji panel sends them. */
  public static void Letters(string text) {
    Event[] events = new Event[text.Length * 2];
    for (int at = 0; at < events.Length; at++)
      events[at] = new Event { type = 1, letter = text[at / 2], flags = at % 2 == 0 ? 4u : 6u };
    if (SendInput((uint)events.Length, events, 40) != events.Length) throw new Exception("No input");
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
// Each has its methods in the order of uiautomationclient.h. What is not used has only its place.
[ComImport, Guid("30cbe57d-d9d0-452a-ab13-7ac5ac4825ee"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAutomation {
  void _1(); void _2(); void _3();
  IElement ElementFromHandle(IntPtr window);
  IElement ElementFromPoint(Place place);
  void _6(); void _7(); void _8(); void _9(); void _10(); void _11(); void _12();
  void _13(); void _14(); void _15(); void _16(); void _17(); void _18();
  [return: MarshalAs(UnmanagedType.IUnknown)] object CreateTrueCondition();
  void _20();
  [return: MarshalAs(UnmanagedType.IUnknown)] object CreatePropertyCondition(int property, object value);
  void _22(); void _23(); void _24(); void _25(); void _26(); void _27(); void _28(); void _29(); void _30();
  void _31(); void _32();
  void AddPropertyChangedEventHandler(IElement element, int scope, IntPtr cache, IChanges handler,
    [MarshalAs(UnmanagedType.SafeArray, SafeArraySubType = VarEnum.VT_I4)] int[] properties);
}
[StructLayout(LayoutKind.Sequential)]
public struct Place { public int X, Y; }
[ComImport, ComVisible(true), Guid("40cd37d4-c756-4b0c-8c6f-bddfeeb13b50"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IChanges {
  void HandlePropertyChangedEvent([MarshalAs(UnmanagedType.IUnknown)] object sender, int property, object value);
}
/** What the window tells tools of its own accord. */
[ComVisible(true), ClassInterface(ClassInterfaceType.None)]
public class Changes : IChanges {
  public readonly ConcurrentQueue<string> Lines = new ConcurrentQueue<string>();
  public void HandlePropertyChangedEvent(object sender, int property, object value) {
    Lines.Enqueue(property + " " + value);
  }
}
[ComImport, Guid("14314595-b4bc-4055-95f2-58f2e42c9855"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IElements {
  int Length();
  IElement GetElement(int index);
}
[ComImport, Guid("d22108aa-8ac5-49a5-837b-37bbb3d7591e"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IElement {
  void _1(); void _2();
  IElement FindFirst(int scope, [MarshalAs(UnmanagedType.IUnknown)] object condition);
  IElements FindAll(int scope, [MarshalAs(UnmanagedType.IUnknown)] object condition);
  void _5(); void _6(); void _7();
  object GetCurrentPropertyValue(int property);
  void _9(); void _10(); void _11(); void _12(); void _13();
  [return: MarshalAs(UnmanagedType.IUnknown)] object GetCurrentPattern(int pattern);
}
[ComImport, Guid("fb377fbe-8ea6-46d5-9c73-6499642d3059"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IInvoke {
  void Invoke();
}
[ComImport, Guid("94cf8058-9b8d-4ab9-8bfd-4cd0a33c8c70"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IToggle {
  void Toggle();
}
[ComImport, Guid("59213f4f-7346-49e5-b120-80555987a148"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IRange {
  void SetValue(double value);
}
[ComImport, Guid("a94cd8b1-0844-4cd6-9d2d-640537ab39e9"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IValue {
  void SetValue([MarshalAs(UnmanagedType.BStr)] string value);
}
public class Element {
  const int descendants = 4;
  static readonly IAutomation automation = (IAutomation)Activator.CreateInstance(
    Type.GetTypeFromCLSID(new Guid("ff48dba4-60ef-4201-aa87-54103eef594e")));
  readonly IElement element;
  Element(IElement element) { this.element = element; }
  public static Element Of(IntPtr window) { return new Element(automation.ElementFromHandle(window)); }
  public static Element At(int x, int y) { return new Element(automation.ElementFromPoint(new Place { X = x, Y = y })); }
  /** Hears of these properties, here and inside. */
  public Changes Watch(int[] properties) {
    Changes changes = new Changes();
    automation.AddPropertyChangedEventHandler(element, 7, IntPtr.Zero, changes, properties);
    return changes;
  }
  /** The first one inside with this name, or null. */
  public Element Find(string name) {
    IElement found = element.FindFirst(descendants, automation.CreatePropertyCondition(30005, name));
    return found == null ? null : new Element(found);
  }
  public string All() {
    IElements all = element.FindAll(descendants, automation.CreateTrueCondition());
    string[] names = new string[all.Length()];
    for (int at = 0; at < names.Length; at++) {
      Element each = new Element(all.GetElement(at));
      names[at] = each.Kind + " '" + each.Get(30005) + "'";
    }
    return String.Join(", ", names);
  }
  object Get(int property) { return element.GetCurrentPropertyValue(property); }
  T Pattern<T>(int pattern) where T : class {
    T found = element.GetCurrentPattern(pattern) as T;
    if (found == null) throw new InvalidOperationException(Get(30005) + " has no pattern " + pattern);
    return found;
  }
  public string Name { get { return (string)Get(30005); } }
  public IntPtr Window { get { return new IntPtr((int)Get(30020)); } }
  public int Kind { get { return (int)Get(30003); } }
  public bool Enabled { get { return (bool)Get(30010); } }
  public bool Focused { get { return (bool)Get(30008); } }
  /** Left, top, width and height, in pixels of the screen. */
  public double[] Box { get { return (double[])Get(30001); } }
  public double Value { get { return (double)Get(30047); } }
  public double Least { get { return (double)Get(30049); } }
  public double Most { get { return (double)Get(30050); } }
  public bool On { get { return (int)Get(30086) == 1; } }
  public string Text { get { return (string)Get(30045); } }
  public void Press() { Pattern<IInvoke>(10000).Invoke(); }
  public void Toggle() { Pattern<IToggle>(10015).Toggle(); }
  public void Slide(double value) { Pattern<IRange>(10003).SetValue(value); }
  public void Write(string value) { Pattern<IValue>(10002).SetValue(value); }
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
    $failed = ''
    # An element can go while it is read.
    try { $result = & $done } catch { $failed = " ($_)" }
    if ($result) { return $result }
    Start-Sleep -Milliseconds 50
  }
  Check $false "$what$failed"
}
function Heard([string]$line, [int]$times = 1) {
  [void](Wait "$line, $times times" { @((Said) | Where-Object { $_ -ceq $line }).Count -ge $times })
}
function Find([string]$name) {
  try { Wait "an element $name" { $top.Find($name) } } catch { throw "$_ It has: $($top.All())" }
}
function Click([string]$name) {
  $left, $above, $width, $height = (Find $name).Box
  Check ($width -gt 0 -and $height -gt 0) "a place for $name"
  [Input]::Move([int]($left + $width / 2), [int]($above + $height / 2))
  [Input]::Click()
}
function Keys([string]$letters) { foreach ($each in $letters.ToUpperInvariant().ToCharArray()) { [Input]::Key([byte]$each) } }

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
  $top = [Element]::Of($window)

  # As an accessibility tool.
  $button = Find 'Press'
  Check ($button.Kind -eq 50000) 'a button'
  $button.Press()
  Heard 'pressed'
  Check (-not (Find 'Off').Enabled) 'a disabled button'
  $switch = Find 'Wind'
  Check (-not $switch.On) 'a switch that is off'
  $changes = $top.Watch(@(30010, 30079))
  $switch.Toggle()
  Heard 'wind true'
  [void](Wait 'the switch on' { $switch.On })
  # Tools may keep what they have read until they are told.
  [void](Wait 'word of the enabled button' { $changes.Lines.ToArray() -ccontains '30010 True' })
  [void](Wait 'word of the selected tab' { $changes.Lines.ToArray() -ccontains '30079 True' })
  $slider = Find 'Level'
  Check ($slider.Least -eq 0 -and $slider.Most -eq 10 -and $slider.Value -eq 3) 'a slider from 0 to 10 at 3'
  $slider.Slide(9)
  Heard 'level 4'
  [void](Wait "the slider's value" { $slider.Value -eq 4 })
  $name = Find 'Name'
  Check ($name.Kind -eq 50004) 'a text field'
  $name.Write('ada')
  Heard 'name ada'
  [void](Wait "the field's text" { $name.Text -ceq 'ada' })

  # As a user.
  [void][Input]::SetForegroundWindow($window)
  [void](Wait 'the window in front' { [Input]::GetForegroundWindow() -eq $window })
  Click 'Press'
  Heard 'pressed' 2
  # The application's own text may be longer than the limit of three. A user can only make it shorter.
  Check ((Find 'Code').Text -ceq 'abcd') "all of the application's text"
  Click 'Code'
  [void](Wait "the code's focus" { (Find 'Code').Focused })
  [Input]::Key(0x23) # End
  Keys 'e'
  [Input]::Key(8) # Backspace
  Heard 'code abc'
  [Input]::Key(8)
  Keys 'xy'
  Heard 'code abx'
  # With a limit of zero, a user can still take away what the application has put there.
  Click 'Fixed'
  [void](Wait "the fixed field's focus" { (Find 'Fixed').Focused })
  [Input]::Key(0x23) # End
  Keys 'z'
  [Input]::Key(8)
  Heard 'fixed "a"'
  [Input]::Key(8)
  Heard 'fixed ""'
  Set-Clipboard 'p'
  Keys 'y'
  [Input]::Hold(0x11, 0x56) # Ctrl and V
  Click 'Name'
  [void](Wait "the field's focus" { (Find 'Name').Focused })
  [Input]::Key(0x23) # End
  Keys ' l'
  Heard 'name ada l'
  Check (@((Said) | Where-Object { $_.StartsWith('fixed ') }).Count -eq 2) 'no new text in the fixed field'
  Check (-not ((Said) -ccontains 'code abcde') -and -not ((Said) -ccontains 'code abxy')) 'no more than the code may have'
  # No input method is here, so this sends what one does. Its last word can come without another letter.
  $field = (Find 'Name').Window
  [Input]::Compose($field, $true)
  Keys 'x'
  Heard 'name ada lx'
  [Input]::Compose($field, $false)
  [Input]::Key(13)
  Heard 'sent ada lx'
  [Input]::Key(9) # Tab
  [void](Wait 'the focus in the notes' { (Find 'Notes').Focused })
  # A line's end counts once, as in JavaScript, and what has no room is cut off.
  Set-Clipboard "x`r`nyz"
  [Input]::Hold(0x11, 0x56) # Ctrl and V
  Heard 'notes "x\ny"'
  # There is room again where the selection was.
  [Input]::Hold(0x10, 0x25) # Shift and Left
  [Input]::Key(13)
  Heard 'notes "x\n\n"'
  foreach ($each in 1..3) { [Input]::Key(8) }
  Heard 'notes ""'
  # An emoji counts as two and is never cut in half.
  $emoji = [char]::ConvertFromUtf32(0x1F600)
  Set-Clipboard "$emoji$emoji"
  [Input]::Hold(0x11, 0x56)
  [void](Wait 'one emoji' { (Find 'Notes').Text -ceq $emoji })
  [Input]::Letters($emoji)
  Keys 'q'
  [void](Wait 'no second emoji' { (Find 'Notes').Text -ceq "${emoji}q" })
  [Input]::Hold(0x10, 0x24) # Shift and Home
  [Input]::Key(8)
  Heard 'notes ""' 2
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
  [void](Wait "the button's focus" { (Find 'Press').Focused })
  Keys ' '
  Heard 'pressed' 3
  $left, $above, $width, $height = (Find 'Rows').Box
  [Input]::Move([int]($left + $width / 2), [int]($above + $height / 2))
  [Input]::Wheel(-1)
  function Scrolls { , @((Said) | Where-Object { $_.StartsWith('scrolled ') }) }
  [void](Wait 'the rows scroll' { Scrolls })
  # Rows are 30 high, and the list shows a part of the last one. The rest of it is not there for a tool.
  $scale = $height / 120
  $middle = [int]($left + $width / 2)
  $last = [Math]::Floor(([int](Scrolls)[-1].Substring(9) + 119) / 30)
  [void](Wait "row $last at the bottom" { [Element]::At($middle, [int]($above + $height - 3 * $scale)).Name -ceq "Row $last" })
  Check ([Element]::At($middle, [int]($above + $height + 4 * $scale)).Name -cne "Row $last") 'no row outside the list'
  # A drag ends when the window loses the mouse, even if no button goes up.
  $before = (Scrolls).Count
  [Input]::Wheel(1)
  [void](Wait 'the rows scroll back' { (Scrolls).Count -gt $before })
  $edge = [int]($left + $width - 5 * $scale)
  [Input]::Move($edge, [int]($above + 10 * $scale))
  [Input]::Down()
  $before = (Scrolls).Count
  [Input]::Move($edge, [int]($above + 50 * $scale))
  [void](Wait 'the scrollbar moves the rows' { (Scrolls).Count -gt $before })
  [Input]::Interrupt($window)
  Start-Sleep -Milliseconds 300
  $before = (Scrolls).Count
  [Input]::Move($edge, [int]($above + 90 * $scale))
  Start-Sleep -Milliseconds 500
  Check ((Scrolls).Count -eq $before) 'rows that stay after the mouse is lost'
  [Input]::Up()
  Click 'Press'
  Heard 'pressed' 4
  [void]$application.CloseMainWindow()
  Check ($application.WaitForExit($limit * 1000)) 'an end after the window is closed'
  Check ($application.ExitCode -eq 0) "a clean end and not $($application.ExitCode)"
} finally {
  if (-not $application.HasExited) { $application.Kill() }
}
Write-Output "Accessibility tools and a user's input reach the application."
