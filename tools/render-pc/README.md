# tools/render-pc: keep SSH to the render PC working

Lanes reach the render PC over SSH with a key. Windows runs everything those sessions start in session 0, whose
desktop heap is small, so leftover processes (headless Chrome, node, PowerShell, conhost) can use it up. New SSH
logins are then reset right after the key exchange ("Connection reset by ... port 22").

When that happens, stop retrying (each attempt adds load) and run `Fix dev SSH.cmd` at the render PC, logged in as
its owner. It asks to run as administrator, then asks before each step:

1. Shows the SSH account's processes and the newest render job log.
2. Ends that account's leftover processes. Every render job started as a `job*.ps1` under `C:\MargoRenders`, and
   everything under it, is kept.
3. Restarts the SSH service. Render jobs keep running.
4. Raises the session-0 desktop heap (the third `SharedSection` number) to 4096 KB, saving the old value to
   `C:\MargoRenders\desktop-heap-backup.txt`. This takes effect only after the next reboot; reboot when no render is
   running.

Lanes keep it from happening: one short SSH session per check, polls no more often than every 2-3 minutes, and every
process a run started ended before it reports (AGENTS.md, "Film renders and their checks").
