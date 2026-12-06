<p align="center">
  <img src="images/logo.png" alt="Repo Scratchpad logo: a smiling Git logo waving from a sticky note" width="180">
</p>

<h1 align="center">Repo Scratchpad</h1>

<p align="center">
  Take quick notes in VS Code’s bottom panel, scoped to the project you’re working on.
</p>

<p align="center">
  <strong><a href="https://marketplace.visualstudio.com/items?itemName=soluml.repo-scratchpad">Install from the Visual Studio Marketplace</a></strong>
</p>

A fork of [Notebox](https://github.com/sapegin/vscode-notebox) by Artem Sapegin, with the same look, but notes are stored per repository instead of globally.

## Install

- From the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=soluml.repo-scratchpad)
- In VS Code, open the Extensions view, search for **Repo Scratchpad** and select **Install**
- From a terminal: `code --install-extension soluml.repo-scratchpad`

## How it works

Open the bottom panel and select **Scratchpad**. The panel header shows which notes you're editing.

Notes are scoped to the folder of the active editor (or the first workspace folder):

| Folder                     | Notes are shared by                                                         | Synced across machines |
| -------------------------- | --------------------------------------------------------------------------- | ---------------------- |
| Git repo with a remote     | every clone and worktree of that remote, for your Git user (`user.email`)   | Yes, via Settings Sync |
| Git repo without a remote  | worktrees of that repo, for your Git user                                   | No                     |
| Not a Git repo             | that directory path                                                         | No                     |
| No folder open             | all windows with no folder (like the original Notebox)                      | No                     |

Remotes are matched on `origin` (or the first remote), normalized so `git@github.com:owner/repo.git` and `https://github.com/owner/repo` count as the same repository.

In untrusted workspaces Git is not run, so notes fall back to the directory scope.

### Where notes are stored

Each scope's notes are a Markdown file in the extension's storage folder, for example `~/.config/Code/User/globalStorage/soluml.repo-scratchpad/owner-repo--repo-<id>.md` (under `~/.vscode-server/data/User/…` in remote sessions). The file name starts with the repository or folder name so you can find it, and you can edit the files directly: changes show up the next time the window gets focus. The **Repo Scratchpad** output channel logs the exact folder.

### Sync

Repository notes are synced through a single Settings Sync entry that holds every repository's notes with the time they were last edited. Each machine merges it with its own files, one repository at a time:

- Notes this machine hasn't seen are added, so a new install gets all your repository notes.
- Notes missing from the synced entry are never deleted locally; they are published again.
- When notes differ, the newer edit wins. If the same notes were edited on two machines without either seeing the other's edit, the older version is kept in the `conflicts` folder next to the notes, and you get a warning.
- Clearing notes is recorded with its time, so it syncs like any other edit.

Using WSL, SSH or containers? Settings Sync runs on your local VS Code, so keep Repo Scratchpad on the same version locally and in the remote, or notes won't sync. Extensions installed from the Marketplace update together; this matters if you install a `.vsix` by hand.

Notes stored by version 0.1 are copied to files the first time 0.2 runs. If a file already exists with different text (for example from an earlier 0.2 build), the 0.1 notes win and the file is kept in the `conflicts` folder.

### Settings

- `scratchpad.syncRepositoryNotes` (default `true`): sync repository notes with VS Code Settings Sync. This requires Settings Sync to be on with **Extensions** selected (extension state syncs as part of that category). Notes are always kept in local files as well.

## Development

```sh
npm install
npm test        # build, type-check, unit tests
npm run package # build scratchpad-<version>.vsix
```

Press F5 in VS Code to launch an Extension Development Host.

## License

MIT, see [License.md](License.md).

Icon based on the [Git logo](https://git-scm.com/downloads/logos) by [Jason Long](https://twitter.com/jasonlong), licensed under [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/). Not affiliated with or endorsed by the Git project.
