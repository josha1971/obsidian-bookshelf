# My Bookshelf (Obsidian plugin)

Track the books you read on a wooden bookshelf inside your vault. Every book is its own Markdown note, so you can also use them with Obsidian Bases / Dataview.

## Features
- **Bookshelf** (ribbon icon, or command **My Bookshelf: Open bookshelf**) showing your covers, with search, genre filter and sorting
- Books shelve themselves by their dates: **Currently reading** (started, not finished), **Finished**, and **Want to read** (no dates)
- Click a book for its details, then **Open notes** to write your full review in the note's body
- Books without a cover get a cloth-bound one with the title on it

## Adding a cover
In the Add/Edit book popup, do any of these:
- Paste a screenshot with Ctrl/Cmd+V, or use the **Paste** button on a phone or tablet
- Drag an image file onto the cover box
- Click the cover box to choose a file or photo

Images over 1200 px are scaled down before saving. Replacing or removing a cover, or deleting its book, moves the old image to trash.

## Settings
- **Bookshelf folder**: where notes and covers are stored (you are asked on first launch)
- **Genres**: the choices in the Genre list, one per line

## Storage layout
```
<your folder>/
  Books/Dune.md     ->  type: book, title, author, genre, pages, rating (1-5),
                        date_started, date_finished, vibe, cover: "[[...]]"
                        (body = your notes / full review)
  Covers/Dune.png
```

## Install on any device: BRAT
1. In Obsidian: Settings -> Community plugins -> Browse -> install **BRAT**, enable it.
2. BRAT settings -> **Add beta plugin** -> paste `josha1971/obsidian-bookshelf`.
3. Enable **My Bookshelf** in Community plugins.

## Updating
Edit files, bump `version` in `manifest.json` (and `versions.json`), commit to `main`.
A GitHub Action publishes a release automatically; in BRAT run **Check for updates**.

## Manual install
Copy `main.js`, `manifest.json`, `styles.css` into `<vault>/.obsidian/plugins/my-bookshelf/`.
