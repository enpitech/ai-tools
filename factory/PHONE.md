# Testing on a phone

Only for criteria with `platform` `android` or `ios`. Everything else is tested without a phone.

**Android.** Run `node <this folder>/scripts/phone-check.mjs`, then take the first route that works:
1. An emulator on this machine. Use one that is running, or start one without a window: `emulator -avd <name> -no-window -no-audio -no-boot-anim`. Wait until `adb shell getprop sys.boot_completed` says 1. Stop only the one you started, when you are done (`adb -s <serial> emu kill`). Never use a person's own phone.
2. The Expo connector, if it is connected. Builds there can wait in a queue.

**iPhone.** A simulator when this machine is a Mac that has one, otherwise the Expo connector. There is no other way.

**Neither works:** the criterion is not checked. Say what was missing. A web version of the screen is not proof for a phone.

**Installing.** Build locally (Expo: `npx expo run:android`). When only screens changed, keep the installed development app and reload it; do not build again. Leave no generated files behind.

**Proof.**
- Every screen: a screenshot (`adb exec-out screencap -p > file.png`).
- Every animation, gesture and move between screens: a recording: `adb shell screenrecord --time-limit <seconds> /data/local/tmp/x.mp4` in the background, do the steps, wait for it to end, then `adb pull` (at most 3 minutes each; `/sdcard` is not ready right after a start). Maestro works too. A recording holds only changing frames, so do the steps while it runs. Look at frames from its start, middle and end before you judge it.
