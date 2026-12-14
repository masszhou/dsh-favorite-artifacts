# Favorite artifacts for DeepSeek Harness

Save the file you have open, not just a path back to a working directory.
The library keeps one local snapshot per absolute path across sessions and workspaces.
Moving, editing or deleting the original does not change the snapshot.

## Use

1. Open a file in a session's right-hand document preview. Click the star in the header to capture the file on disk.
2. Select **Favorite artifacts** in the left sidebar, below Context Insights if installed. On wide screens the list and reader appear side by side. On small screens open a result and use **File list** to go back.
3. Search by title, path, workspace or text. Space-separated terms must all match, ignoring case. Filter by extension or workspace. Sort by date saved, last update, name or size.
4. Use **Download** for the selected file, or **Export results as ZIP** for every filtered result. Clear filters to export the library. Exports contain the original snapshot bytes, not a screenshot or a rendered conversion. ZIP flattens directories and numbers duplicate names.
5. **Update snapshot** replaces the saved version from the original path and session. A failed read leaves the existing copy intact. Click a filled star to remove just the snapshot. Both actions ask for confirmation. There is no version history.

The UI follows DSH's language and theme settings. English and Simplified Chinese are included.

## Preview and storage

- Markdown (including tables), HTML, UTF-8 text, common images and browser-supported PDFs have previews. Other files can be saved and downloaded. Text indexing and text-based previews cover UTF-8 files up to 2 MiB without NUL bytes. Search scans the saved source text, including markup, rather than crawling linked documents.
- Save single files up to 32 MiB, subject to the host's lower file limit. ZIP exports are built locally in the browser, up to 128 MiB of input per export.
- HTML and Markdown are displayed in sandboxed frames. Only the file itself is captured. Linked stylesheets, scripts, fonts and images are not bundled. Prefer self-contained documents. HTML inline scripts are off by default. Only enable them for trusted files: scripts can navigate the preview frame. Downloaded HTML is the original file and is not sandboxed by the plugin when opened outside DSH.
- Data is stored as plaintext in a private directory on the DSH host, outside this repository: `$DSH_HOME/favorite-artifacts/<profile>.sqlite`. The fallback home is `~/.dsh`; a host process without `DSH_PROFILE` uses `default.sqlite`. Instances with the same home and database name share a library. Protect this directory and its backups as you would the original files. Disabling the plugin does not erase it.
- The Web API uses DSH's owner-only Connection routes. The optional agent interaction is via `favorite_artifact` (save, search, update, remove); it is instructed to operate only on explicit request and limited to the calling session. Search returns at most 30 matches to the agent. Browser downloads stay in the UI.

## Installation

Use the Web edition of DeepSeek Harness (tested registration on `0.2.3-alpha.2`) with Node.js 22.13 or later and built-in SQLite. Clone this repository, then use **Plugins > Add plugin** to install the absolute path to the checkout. The client is prebuilt and there are no runtime npm dependencies. Keep the directory in place while the plugin is installed by local link.

```sh
git clone https://github.com/masszhou/dsh-favorite-artifacts.git
```

## Development

```sh
npm ci --ignore-scripts
npm test
npm run build
```

Edit `src/client.jsx`, `src/files.js`, `src/style.css` and `locale/` for the Web interface. Commit the regenerated `client.js` and `THIRD_PARTY.md`. `index.js` registers the host route and tool; `library.js` owns the shared SQLite operations. Recompose the installed plugin and refresh the DSH page after rebuilding.

MIT. See `THIRD_PARTY.md` for the bundled client libraries.
