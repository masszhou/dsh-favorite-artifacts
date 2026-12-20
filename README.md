# Favorite artifacts for DeepSeek Harness

Save the file you have open, not just a path back to a working directory.
The library keeps one current snapshot per absolute path across sessions and workspaces.
Moving, editing or deleting the original does not change the snapshot.

## Use

1. Open a file in a session's right-hand document preview. Click the star in the header to capture the file on disk.
2. Select **Favorite artifacts** in the left sidebar, below Context Insights if installed. On wide screens the list and reader appear side by side. On small screens open a result and use **File list** to go back.
3. Search by title, path, workspace or text. Space-separated terms must all match, ignoring case. Filter by extension or workspace. Sort by date saved, last update, name or size.
4. Fill in HTML documents **inside Favorite artifacts**, not in the original DSH preview. Changes save automatically. Wait for **Saved** before closing the page. If a save fails, the draft stays in this page until you leave. If another tab changed the same document, export your draft before choosing to discard it and reload.
5. **Export** downloads one file. **Export results as ZIP** downloads every filtered result with duplicate names numbered. Both include saved form values and document storage. Untouched files keep their exact bytes. Treat filled exports as private.
6. **Update** checks the original file. Unchanged or inaccessible files leave your favorite intact. If the file changed, a filled snapshot becomes a separate timestamped copy and the new version starts clean. Without saved input the current snapshot is replaced. Historical copies remain editable but do not follow the source. Click a filled star to delete just that favorite and its saved input.

## Return to the source

Choose **Open original** to return to the session where you starred the file and reveal its current version in the DSH right sidebar. The adjacent arrow also lets you visit just the conversation or copy the original path on the DSH host. This works for existing favorites and saved copies without reimporting them.

The plugin saves pending input in the active reader before navigating. If saving fails, the reader stays open. Opening the original leaves the snapshot and its saved input in the library. It does not write those values into the source file. Use **Update** only when you want to refresh the snapshot.

If the file moved or was deleted, you can still visit the session. Restore an archived session in DSH before opening it. If the session is gone, the snapshot and its path remain available.

No related files are copied. The original opens with DSH's own preview capabilities. Its interactive HTML viewer can load directly linked relative stylesheets and classic scripts. Some resources, including relative images, can still be missing.

## HTML notes

- Supports static input fields, checkboxes, radio buttons, text areas, selects and plain text in contenteditable regions. Password, file and hidden inputs are excluded from form capture. Form changes are compared with the document defaults. The plugin does not preserve arbitrary JS state, dynamically created controls, rich text formatting or remote data.
- A small isolated script restores form fields. Document scripts remain blocked unless you explicitly enable them for a trusted document. When enabled, writes through localStorage after interaction use a private store for each snapshot, not the DSH origin. A document can put sensitive data into its own storage; do not enter secrets. Each snapshot supports 512 KiB of saved state (UTF-8 JSON).
- Filled HTML exports use static form defaults and may contain a script to initialize a local copy of that snapshot's storage. They do not connect back to DSH. Opening an export outside DSH can run the original document's scripts. The source view and search index use the original file, not your personal input.
- Version 0.2 adds a separate SQLite progress table. Existing version 0.1 snapshots need no re-import.

The UI follows DSH's language and theme settings. English and Simplified Chinese are included.

## Preview and storage

- HTML previews, source view and saved input support UTF-8 `.html` and `.htm` snapshots without NUL bytes up to the 32 MiB snapshot limit. Starting with 0.3.1, the plugin automatically recognizes older large HTML snapshots when the library opens, even if the original file is gone.
- Full-text search, Markdown previews (including tables) and plain text previews cover UTF-8 files up to 2 MiB without NUL bytes. Larger HTML files are searchable by title, file name, path and workspace. Common images and browser-supported PDFs also have previews. Other files can be saved and downloaded.
- Save single files up to 32 MiB, subject to the host's lower file limit. ZIP exports are built locally in the browser, up to 128 MiB of input per export.
- HTML and Markdown are displayed in sandboxed frames. Only the file itself is captured. Linked stylesheets, scripts, fonts and images are not bundled. Prefer self-contained documents. HTML inline scripts are off by default. Only enable them for trusted files: scripts can navigate the preview frame. Downloaded HTML is not sandboxed by the plugin when opened outside DSH.
- By default, data is stored as plaintext in a private directory on the DSH host: `$DSH_HOME/favorite-artifacts/<profile>.sqlite`. The fallback home is `~/.dsh`; a host process without `DSH_PROFILE` uses `default.sqlite`. Instances with the same home and database name share a library. Protect this directory and its backups as you would the original files. Disabling the plugin does not erase it.
- The Web API uses DSH's owner-only Connection routes. The optional agent interaction is via `favorite_artifact` (save, search, update, remove); it is instructed to operate only on explicit request and limited to the calling session. Search returns at most 30 matches to the agent. Browser downloads stay in the UI.

## Change storage location

Open **Plugins > Favorite artifacts**. The settings section shows the full SQLite path on the DSH host, not the browser computer. Enter an absolute **directory** path, choose **Save location** and confirm. Use a private, persistent directory outside a repository. In a container, use a mounted path visible to DSH.

The owner-only action copies the current database, including every saved input and historical copy, verifies SQLite integrity, and switches the profile using the DSH config editor. Changes are blocked during migration. The old database remains as an independent backup; it no longer tracks edits. The destination must support hard links and must not contain a database or SQLite sidecar of the same name. The plugin never merges or overwrites libraries. If configuration fails after copying, check the displayed location; both copies can remain. If a custom mount disappears, restore it instead of creating an empty library. Stop other DSH processes sharing the same file before moving it.

## Installation

Version 0.4.1 adds DSH Web `0.3.0-rc.4` (React 19) and retains the `0.2.3-alpha.2` line (React 18). Use a Node.js version supported by your host with built-in SQLite.

In **Plugins → Discover**, add `git+https://github.com/masszhou/dsh-plugin-index.git`, refresh and choose **Favorite artifacts**. Choose **Update** for a pinned Git installation of 0.4.0. Keep the existing storage directory and profile to reuse snapshots and saved HTML inputs.

For development, clone this repository, then use **Plugins > Add plugin** to install the absolute path to the checkout. The client is prebuilt and there are no runtime npm dependencies. Keep the directory in place while the plugin is installed by local link.

```sh
git clone https://github.com/masszhou/dsh-favorite-artifacts.git
```

## Development

```sh
npm ci --ignore-scripts
npm test
npm run build
```

Edit `src/client.jsx`, `src/html.js`, `src/progress.js`, `src/files.js`, `src/style.css` and `locale/` for the Web interface. Commit the regenerated `client.js` and `THIRD_PARTY.md`. `index.js` registers the host route and tool; `library.js` owns the shared SQLite operations; `storage.js` handles database location and migration. Recompose the installed plugin and refresh the DSH page after rebuilding.

MIT. See `THIRD_PARTY.md` for the bundled client libraries.
