# tools/nas: copy renders from the render PC straight to the NAS

Renders, bakes and caches are made on the render PC's local drive (for example `C:\MargoRenders\<Film>`) and each
finished file is copied to the NAS. A lane that reaches the render PC over SSH logs in with a key, so Windows never
unlocks the saved NAS login for it. These scripts let a scheduled task running as the PC owner's own account do the
copying instead, so nothing is relayed through another machine (see AGENTS.md, "Film renders and their checks").

| File | What it does |
|---|---|
| `send-to-nas.ps1` | Queues a file: adds a hard link to it in `C:\MargoRenders\outbox\<NAS folder>\`. The original stays where it is. |
| `copy-to-nas.ps1` | Run by the task every 5 minutes. Copies every queued file to the same folder on the NAS, smallest first, checks size and SHA-256, removes the link and logs one line per file in `C:\MargoRenders\copy-to-nas.log`. A failed copy stays queued and is tried again on the next run. |
| `setup-copy-to-nas.ps1`, `Set up Margo copy to NAS.cmd` | One-time setup: checks the account can reach the NAS, creates the task (Windows asks for the account's password), runs a test copy. |
| `selftest.ps1` | Checks the queue and copy against two local folders; needs no NAS. |

## Set up on the render PC

1. Copy this folder to `C:\MargoRenders\tools\`.
2. Write `C:\MargoRenders\tools\nas.json` with the NAS root (it stays on that PC and is never committed):

   ```json
   { "root": "\\\\server\\share\\YouTube" }
   ```

3. Logged in as the account that owns the NAS login, double-click `Set up Margo copy to NAS.cmd` and accept the
   administrator prompt. Type the Windows password when `schtasks` asks (not the PIN). It ends with "Working: the test
   file reached the NAS."

## Use

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File C:\MargoRenders\tools\send-to-nas.ps1 "C:\MargoRenders\<Film>\draft.mp4" "Channel-Films\Content\<Film>\previews"
```

Report a NAS path only after its `OK` line appears in `C:\MargoRenders\copy-to-nas.log`.

## Check the scripts

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools\nas\selftest.ps1
```

It queues a file, copies it to a local stand-in for the NAS, and checks the copy matches, the original is kept and the
outbox is empty again. A non-zero exit means a step failed.

The copier streams SHA-256 through .NET for the file and the movie receipt. The self-test covers a launcher where PowerShell’s `Get-FileHash` command is unavailable. [NIST, Secure Hash Standard](https://csrc.nist.gov/pubs/fips/180-4/upd1/final) · [Microsoft, .NET ComputeHash(Stream)](https://learn.microsoft.com/en-us/dotnet/api/system.security.cryptography.hashalgorithm.computehash)
Production movie transfers require the authenticated `.inputs.json` written by the Margo encoder. Sending checks the movie and stages its receipt. The scheduled copier independently verifies both under read locks before delivering either one. Directly staging an unsigned movie leaves it in the outbox and the copy task fails. For a standalone installation, set the absolute path to the trusted local public-engine checkout in the `engine` field of `nas.json`. The scheduled account needs access to the render account's verifier key. Ordinary model and source file transfers use the normal size and SHA-256 checks.

## Check for duplicate artifacts before a copy

When a delivery requires byte-level deduplication, pass the allowed NAS root and a JSON array of artifact records to
`find-identical-files.py` (Python 3.12 or newer). A record includes a `source` path and may carry other fields for
the delivery. The scanner reads directories concurrently, compares sizes before hashing and records the NAS
path in `matched` when it finds the same SHA-256. It does not follow links or junctions, and a missing directory or
unreadable candidate fails the scan. Queue only unmatched records through the checked copy task.

```sh
python tools/nas/find-identical-files.py Y:/ delivery-plan.json
```