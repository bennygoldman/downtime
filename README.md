# meanwhile

A Claude Code mod that gives you something healthy to do while Claude works.
When a turn runs longer than a few seconds, a **Meanwhile** pane opens beside the
chat with the next page of the book you're reading from your Calibre-Web
library. Every few turns it offers a one-minute movement break instead. When
Claude finishes, the pane shrinks to a small widget instead of closing, so you
can finish your sentence. Restore it to keep reading, or press **Back to Claude**.

## Install

In the Claude desktop app: click **+** next to the prompt box → **Plugins** →
**Add marketplace** → `bennygoldman/downtime` → **Add plugin** (meanwhile).

From a terminal session:

```
/plugin install meanwhile --marketplace bennygoldman/downtime
```

## Setup

Installing asks for these settings. Change them later under `/config` → **meanwhile**
(the password is set in the plugin's settings, not the config menu):

| Field | What it is |
| --- | --- |
| Calibre-Web URL | e.g. `https://books.your-tailnet.ts.net` (the root, not `/opds`) |
| Username / password | Your Calibre-Web login; the password is kept in secure storage |
| Seconds before the pane opens | Default 3. Turns shorter than this never show it |
| Movement break every Nth time | Default 4. `0` turns them off |
| Characters per page | Default 1400 |

Then run `/meanwhile book` (or `/meanwhile book le guin` to search) and pick a book.
`/meanwhile` on its own opens the reader any time.

## How it works

- Uses Calibre-Web's OPDS feed (`/opds/new`, `/opds/search/<q>`) to list books.
- Downloads the EPUB once with `curl` (credentials go over stdin, not argv) into
  `~/.cache/meanwhile/`, then reads chapters with `unzip`. Both ship with macOS.
- Your place in each book is kept between sessions.
- The pane only opens for the main conversation's turns, not subagents'.

## Develop

```
claude plugin validate .
claude plugin test .
tsc -p .
```
