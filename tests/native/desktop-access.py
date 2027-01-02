"""Uses the Linux host from outside: as an accessibility tool through AT-SPI, and as a user through X events.

    desktop-access.py <ludic-desktop> <bundle>

tools/native/test-desktop.mjs runs it. It needs an X display with a window manager, a D-Bus session, xdotool,
wmctrl, and Python's bindings of AT-SPI: python3-gi and gir1.2-atspi-2.0 on Ubuntu.
"""

import subprocess
import sys
import threading
import time

import gi

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi  # noqa: E402

LIMIT = 15
said = []


def wait(what, find):
    """Waits for something the host does by itself. The limit is only for a failing host."""
    end = time.monotonic() + LIMIT
    while time.monotonic() < end:
        found = find()
        if found:
            return found
        time.sleep(0.05)
    raise AssertionError(f"Never saw {what}. The application said {said}")


def heard(line, times=1):
    wait(f"{times} x {line!r}", lambda: said.count(line) >= times)


def tree(node):
    yield node
    for index in range(node.get_child_count()):
        child = node.get_child_at_index(index)
        if child is not None:
            yield from tree(child)


def application(process):
    desktop = Atspi.get_desktop(0)
    for index in range(desktop.get_child_count()):
        each = desktop.get_child_at_index(index)
        if each is not None and each.get_process_id() == process:
            return each
    return None


def named(top, name, role=None):
    """Nodes come and go while the tree is read, and a node that is gone raises an error."""
    top.clear_cache()
    try:
        for node in tree(top):
            if node.get_name() == name and (role is None or node.get_role() == role):
                return node
    except gi.repository.GLib.Error:
        pass
    return None


def xdotool(*args):
    return subprocess.run(["xdotool", *map(str, args)], check=True, capture_output=True, text=True).stdout.strip()


def check(passed, what):
    if not passed:
        raise AssertionError(f"Expected {what}. The application said {said}")


def has(node, state):
    node.clear_cache()
    return node.get_state_set().contains(state)


def tools(top):
    role = Atspi.Role
    find = lambda name, kind=None: wait(f"{name} {kind}", lambda: named(top, name, kind))  # noqa: E731
    button = find("Press", role.PUSH_BUTTON)
    actions = [button.get_action_name(index) for index in range(button.get_n_actions())]
    check(actions == ["node.press"], f"one action and not {actions}")
    button.do_action(0)
    heard("pressed")

    off = find("Off", role.PUSH_BUTTON)
    check(off.get_n_actions() == 0, "no action for a disabled button")
    check(not has(off, Atspi.StateType.ENABLED), "a disabled button")

    switch = named(top, "Wind")
    check(switch is not None and not has(switch, Atspi.StateType.CHECKED), "a switch that is off")
    switch.do_action(0)
    heard("wind true")
    wait("the switch on", lambda: has(switch, Atspi.StateType.CHECKED))

    slider = find("Level", role.SLIDER)
    limits = (slider.get_minimum_value(), slider.get_maximum_value(), slider.get_current_value())
    check(limits == (0, 10, 3), f"a slider from 0 to 10 at 3 and not {limits}")
    slider.set_current_value(9)
    heard("level 4")
    wait("the slider's value", lambda: slider.get_current_value() == 4)

    name = find("Name")
    check(has(name, Atspi.StateType.EDITABLE), "a field that can be edited")
    name.insert_text(0, "Ada", 3)
    heard("name Ada")
    length = Atspi.Text.get_character_count(name)
    text = Atspi.Text.get_text(name, 0, length)
    check(text == "Ada", f"the field's text and not {text!r} with {length} characters")

    # GTK takes the length in bytes.
    insert = lambda field, at, text: field.insert_text(at, text, len(text.encode()))  # noqa: E731
    # The application's own text may be longer than the limit of three. A user can only make it shorter.
    code = find("Code")
    text = Atspi.Text.get_text(code, 0, Atspi.Text.get_character_count(code))
    check(text == "abcd", f"all of the application's text and not {text!r}")
    insert(code, 4, "e")
    code.delete_text(0, 2)
    heard("code cd")
    # An emoji counts as two, as in JavaScript, and is never cut in half.
    insert(code, 2, "\U0001f600")
    code.delete_text(0, 1)
    heard("code d")
    insert(code, 1, "\U0001f600x")
    heard("code d\U0001f600")
    notes = find("Notes")
    insert(notes, 0, "\U0001f600\U0001f600")
    heard('notes "\U0001f600"')
    notes.delete_text(0, 1)
    heard('notes ""')


def user(top):
    window = wait("the window", lambda: xdotool("search", "--name", "^Ludic access$")).splitlines()[-1]
    xdotool("windowactivate", "--sync", window)

    def middle(name):
        box = named(top, name).get_extents(Atspi.CoordType.WINDOW)
        check(box.width > 0 and box.height > 0, f"a place for {name}")
        return box.x + box.width // 2, box.y + box.height // 2

    def click(name):
        xdotool("mousemove", "--window", window, *middle(name))
        xdotool("click", 1)

    click("Press")
    heard("pressed", 2)
    # Keys reach the field that the pointer chose.
    click("Name")
    wait("the field's focus", lambda: has(named(top, "Name"), Atspi.StateType.FOCUSED))
    xdotool("key", "End")
    xdotool("type", " L")
    heard("name Ada L")
    # The application moves the focus.
    xdotool("key", "Tab")
    wait("the focus in the notes", lambda: has(named(top, "Notes"), Atspi.StateType.FOCUSED))
    xdotool("type", "a")
    xdotool("key", "Return")
    xdotool("type", "b")
    heard('notes "a\\nb"')
    # It is full now.
    xdotool("type", "c")
    click("Wind")
    heard("wind false")
    check([line for line in said if line.startswith("notes ")][-1] == 'notes "a\\nb"', "no more than three characters")
    # A press leaves the focus with the canvas. Tab goes to the first control from there, which takes keys too.
    xdotool("key", "Tab")
    wait("the button's focus", lambda: has(named(top, "Press", Atspi.Role.PUSH_BUTTON), Atspi.StateType.FOCUSED))
    xdotool("key", "space")
    heard("pressed", 3)
    # One notch.
    xdotool("mousemove", "--window", window, *middle("Rows"))
    xdotool("click", 5)
    wait("the rows scroll", lambda: any(line.startswith("scrolled ") for line in said))
    subprocess.run(["wmctrl", "-i", "-c", hex(int(window))], check=True)


def main():
    host = subprocess.Popen(sys.argv[1:3], stdout=subprocess.PIPE, text=True)

    def listen():
        for line in host.stdout:
            said.append(line.rstrip("\n"))

    threading.Thread(target=listen, daemon=True).start()
    try:
        heard("ready")
        top = wait("the application on the accessibility bus", lambda: application(host.pid))
        tools(top)
        user(top)
        check(host.wait(LIMIT) == 0, f"a clean end and not {host.returncode}")
    finally:
        if host.poll() is None:
            host.kill()
    print("Accessibility tools and a user's input reach the application.")


main()
