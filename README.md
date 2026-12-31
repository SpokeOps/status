# status.spokeops.cloud

Whether SpokeOps answers, seen from outside. GitHub runs it: nothing here depends on SpokeOps' own servers or their bill.

- `check.mjs` asks the website, the API and sign-in every 5 minutes (`.github/workflows/check.yml`: each check starts the
  next one, and GitHub's schedule starts the row again when it broke). A part that doesn't answer is asked again after
  2 minutes. When both fail, an issue opens and GitHub mails everyone who watches this repository. It closes itself when
  everything answers again.
- `site/` is the page. The checks' numbers (`status.json`: now, 90 days, outages) live on the branch `data`.
- `node --test test/*.test.mjs` tests both. No packages, no secret.

## Tell customers something

Edit [`site/notes.txt`](site/notes.txt) on github.com and commit to `main`. The page shows it about a minute later.
The first line is the title, the lines after it the text, an empty line ends the note. When it is over, move it under
BEFORE.

```
NOW

Sign-in is slow
We found the cause and are putting the fix in place. Next word at 3 PM Central.

BEFORE

Runs waited in line on Dec 12
From 2:05 PM to 2:40 PM Central, new runs started up to 20 minutes late. No run was lost.
```

## Set up, once

1. Make the public repository `SpokeOps/status` with these files on `main`.
2. Settings, Pages: Source = **GitHub Actions**.
3. Watch, **All Activity**, signed in as whoever should get the mail. To assign the issue to somebody too: Settings, Secrets
   and variables, Actions, Variables, `TELL` = their GitHub login (several with commas).
4. Settings, Pages, Custom domain: `status.spokeops.cloud`. Then at the domain's DNS a CNAME record, `status` to
   `spokeops.github.io`. When GitHub offers it (up to a day), tick **Enforce HTTPS**.
5. Settings, Environments: a new one named `pause` with a wait timer of 4 minutes.
6. Actions, Check, **Run workflow**. The page is up when it is green.

To hear an alarm on a phone: the GitHub app, signed in as that login, with its push notifications on.
