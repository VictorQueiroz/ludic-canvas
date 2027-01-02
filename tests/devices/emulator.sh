#!/usr/bin/env bash
# Starts an Android emulator with Chrome on a hosted Linux runner, and waits until it has booted.
set -euo pipefail
image='system-images;android-36;google_apis_playstore;x86_64'
logs=build/devices
mkdir -p "$logs" "$ANDROID_AVD_HOME"
export PATH="$ANDROID_HOME/emulator:$ANDROID_HOME/platform-tools:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"
if [[ -n ${GITHUB_PATH:-} ]]; then echo "$ANDROID_HOME/platform-tools" >>"$GITHUB_PATH"; fi
# The runner has KVM, but not for its own user.
echo 'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"' |
  sudo tee /etc/udev/rules.d/99-kvm.rules >/dev/null
sudo udevadm control --reload-rules
sudo udevadm trigger --name-match=kvm
# The emulator must find the key of a running server, or the device refuses it.
adb start-server
# sdkmanager stops reading before yes stops writing.
# A download fails now and then. Without the image, the next command says so.
for _ in 1 2 3; do
  (yes || true) | sdkmanager --install emulator platform-tools "$image" >>"$logs/sdk.log" && break
  sleep 10
done
echo no | avdmanager create avd --force -n ludic -k "$image" -d pixel_6
# Without a hardware keyboard, Android shows the one on screen.
config="$ANDROID_AVD_HOME/ludic.avd/config.ini"
sed -i '/^hw\.keyboard *=/d; /^hw\.ramSize *=/d' "$config"
printf 'hw.keyboard=no\nhw.ramSize=3072\n' >>"$config"
nohup emulator -avd ludic -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader_indirect \
  >"$logs/emulator.log" 2>&1 &
for _ in $(seq 150); do
  # Android says that it has booted a little before it unlocks the user's storage, and finds no Chrome until then.
  if [[ $(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r') == 1 &&
    $(adb shell am get-started-user-state 0 2>/dev/null | tr -d '\r') == RUNNING_UNLOCKED ]]; then exit 0; fi
  sleep 2
done
echo 'The emulator did not boot within five minutes' >&2
exit 1
