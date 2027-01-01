/* My Bookshelf - plain JavaScript, no build step required. */
const {
  Plugin, ItemView, Modal, Setting, PluginSettingTab, Notice, TFile, TFolder,
  AbstractInputSuggest, normalizePath, setIcon, stringifyYaml,
} = require("obsidian");

const VIEW_TYPE = "my-bookshelf-view";
const BOOK_TYPE = "book";
const DEFAULT_GENRES = [
  "Fantasy", "Science Fiction", "Mystery", "Thriller", "Horror", "Romance",
  "Historical Fiction", "Literary Fiction", "Classics", "Young Adult", "Graphic Novel",
  "Short Stories", "Poetry", "Biography & Memoir", "History", "True Crime", "Science",
  "Philosophy", "Religion & Spirituality", "Self-Help", "Business", "Travel", "Cooking",
  "Other Nonfiction",
];
const DEFAULT_SETTINGS = { folder: "", genres: DEFAULT_GENRES };
const SHELVES = [
  { key: "reading", label: "Currently reading" },
  { key: "finished", label: "Finished" },
  { key: "unread", label: "Want to read" },
];
const MAX_COVER_EDGE = 1200; // px; bigger screenshots are scaled down before saving
const COVER_EXT = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };

/* ---------- helpers ---------- */

/* Turns a title into a safe file name. The exact title is kept in the note's "title" property. */
function fileNameFor(title) {
  const s = title.replace(/[\\/:*?"<>|#^\[\]]/g, " ").replace(/\s+/g, " ").trim()
    .slice(0, 120).replace(/^\.+/, "").replace(/[. ]+$/, "");
  return s || "Untitled book";
}

function toText(v) {
  if (v === undefined || v === null) return "";
  return (Array.isArray(v) ? v.join(", ") : String(v)).trim();
}

function toPositiveInt(v) {
  const n = Math.round(Number(toText(v) || NaN));
  return Number.isFinite(n) && n > 0 ? n : null;
}

function toRating(v) {
  const n = toPositiveInt(v);
  return n ? Math.min(5, n) : null;
}

function toDate(v) {
  const m = toText(v).match(/^\d{4}-\d{2}-\d{2}/);
  return m ? m[0] : "";
}

function formatDate(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function stars(n) { return "★".repeat(n) + "☆".repeat(5 - n); }

function shelfOf(book) { return book.finished ? "finished" : book.started ? "reading" : "unread"; }

function sortTitle(t) { return t.replace(/^(the|a|an)\s+/i, ""); }

/* A stable colour per title, for books that have no cover yet. */
function hueFor(text) {
  let h = 0;
  for (const c of text) h = (h * 31 + c.codePointAt(0)) % 360;
  return h;
}

function isTag(el, ...tags) { return !!el && tags.includes(el.tagName); }

/* Enter saves a modal (Cmd/Ctrl+Enter also works). */
function bindEnterToSave(modal, submit) {
  modal.scope.register([], "Enter", (evt) => {
    if (evt.isComposing || isTag(evt.target, "TEXTAREA", "BUTTON", "SELECT")) return;
    submit();
    return false;
  });
  modal.scope.register(["Mod"], "Enter", () => { submit(); return false; });
}

/* On phones the on-screen keyboard covers the bottom of the screen without resizing the page.
   Track the visible viewport so the popup shrinks to it, scrolls, and keeps the focused field in view. */
function keepAboveKeyboard(modal) {
  const vv = window.visualViewport;
  if (!vv) return;
  const c = modal.containerEl, m = modal.modalEl;
  const fit = () => {
    c.style.top = vv.offsetTop + "px";
    c.style.bottom = "auto";
    c.style.height = vv.height + "px";
    m.style.maxHeight = Math.max(200, vv.height - 16) + "px";
    const active = m.ownerDocument.activeElement;
    if (m.contains(active) && isTag(active, "INPUT", "TEXTAREA")) active.scrollIntoView({ block: "nearest" });
  };
  const onFocus = (e) => {
    if (!isTag(e.target, "INPUT", "TEXTAREA")) return;
    setTimeout(() => { fit(); e.target.scrollIntoView({ block: "center", behavior: "smooth" }); }, 350);
  };
  fit();
  vv.addEventListener("resize", fit);
  vv.addEventListener("scroll", fit);
  m.addEventListener("focusin", onFocus);
  const origClose = modal.onClose.bind(modal);
  modal.onClose = () => {
    vv.removeEventListener("resize", fit);
    vv.removeEventListener("scroll", fit);
    m.removeEventListener("focusin", onFocus);
    origClose();
  };
}

/* ---------- cover images ---------- */

function firstImage(dataTransfer) {
  return Array.from((dataTransfer && dataTransfer.files) || []).find((f) => f.type.startsWith("image/")) || null;
}

/* Returns { blob, ext } ready to save, scaling down oversized screenshots. Throws if it is not a readable image. */
async function prepareCover(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const w = img.naturalWidth, h = img.naturalHeight;
    const scale = Math.min(1, MAX_COVER_EDGE / Math.max(w, h));
    if (scale === 1 && COVER_EXT[blob.type]) return { blob, ext: COVER_EXT[blob.type] };
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const out = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
    if (!out) throw new Error("could not resize image");
    return { blob: out, ext: "jpg" };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/* Draws a book: its cover image, or a cloth-bound cover with the title when there is none. */
function renderBook(parent, book, coverUrl) {
  const el = parent.createDiv({ cls: "mbs-book" });
  const cloth = () => {
    el.empty();
    const c = el.createDiv({ cls: "mbs-cloth" });
    c.style.setProperty("--mbs-hue", String(hueFor(book.title)));
    c.createDiv({ cls: "mbs-cloth-title", text: book.title });
    if (book.author) c.createDiv({ cls: "mbs-cloth-author", text: book.author });
  };
  if (coverUrl) {
    const img = el.createEl("img", { attr: { alt: "", draggable: "false" } });
    img.addEventListener("error", cloth);
    img.src = coverUrl;
  } else cloth();
  return el;
}

/* ---------- folder picking ---------- */

class FolderSuggest extends AbstractInputSuggest {
  constructor(app, inputEl) {
    super(app, inputEl);
    this.inputEl = inputEl;
  }
  getSuggestions(query) {
    const q = query.toLowerCase();
    return this.app.vault.getAllLoadedFiles()
      .filter((f) => f instanceof TFolder && !f.isRoot() && f.path.toLowerCase().includes(q))
      .slice(0, 50);
  }
  renderSuggestion(folder, el) { el.setText(folder.path); }
  selectSuggestion(folder) {
    this.inputEl.value = folder.path;
    this.inputEl.trigger("input");
    this.close();
  }
}

class FolderModal extends Modal {
  constructor(app, current, onSubmit) {
    super(app);
    this.value = current || "Bookshelf";
    this.onSubmit = onSubmit;
  }
  onOpen() {
    const { contentEl } = this;
    bindEnterToSave(this, () => this.submit());
    keepAboveKeyboard(this);
    this.setTitle("Choose bookshelf folder");
    contentEl.createEl("p", {
      text: "Your book notes and cover images are stored here. Pick an existing folder or type a new name; it is created if missing.",
      cls: "setting-item-description",
    });
    new Setting(contentEl).setName("Folder").addText((t) => {
      t.setPlaceholder("e.g. Bookshelf").setValue(this.value).onChange((v) => (this.value = v));
      new FolderSuggest(this.app, t.inputEl);
    });
    new Setting(contentEl)
      .addButton((b) => b.setButtonText("Save").setCta().onClick(() => this.submit()))
      .addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()));
  }
  async submit() {
    const path = normalizePath(this.value.trim());
    if (!this.value.trim() || path === "/" || path === ".") {
      new Notice("Please enter a folder name.");
      return;
    }
    this.close();
    await this.onSubmit(path);
  }
  onClose() { this.contentEl.empty(); }
}

/* ---------- confirm ---------- */

class ConfirmModal extends Modal {
  constructor(app, title, message, label, onConfirm) {
    super(app);
    Object.assign(this, { heading: title, message, label, onConfirm });
  }
  onOpen() {
    this.setTitle(this.heading);
    this.contentEl.createEl("p", { text: this.message });
    new Setting(this.contentEl)
      .addButton((b) => b.setButtonText(this.label).setWarning().onClick(() => { this.close(); this.onConfirm(); }))
      .addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()));
  }
  onClose() { this.contentEl.empty(); }
}

/* ---------- book details (opened from the shelf) ---------- */

class BookModal extends Modal {
  constructor(plugin, book) {
    super(plugin.app);
    this.plugin = plugin;
    this.book = book;
  }
  onOpen() {
    const { contentEl, book } = this;
    this.modalEl.addClass("mbs-modal", "mbs-detail-modal");
    const wrap = contentEl.createDiv({ cls: "mbs-detail" });
    renderBook(wrap.createDiv({ cls: "mbs-detail-cover" }), book, this.plugin.coverUrl(book));

    const info = wrap.createDiv({ cls: "mbs-detail-info" });
    info.createEl("h2", { text: book.title });
    if (book.author) info.createDiv({ cls: "mbs-detail-author", text: "by " + book.author });
    if (book.rating) info.createDiv({ cls: "mbs-detail-stars", text: stars(book.rating), attr: { "aria-label": `${book.rating} out of 5 stars` } });
    if (book.vibe) info.createEl("blockquote", { cls: "mbs-detail-vibe", text: book.vibe });

    const facts = info.createEl("dl", { cls: "mbs-facts" });
    const fact = (label, value) => {
      if (!value) return;
      facts.createEl("dt", { text: label });
      facts.createEl("dd", { text: value });
    };
    fact("Genre", book.genre);
    fact("Pages", book.pages && book.pages.toLocaleString());
    fact("Started", book.started && formatDate(book.started));
    fact("Finished", book.finished && formatDate(book.finished));

    new Setting(contentEl).setClass("mbs-buttons")
      .addButton((b) => b.setButtonText("Open notes").setCta().onClick(() => {
        this.close();
        this.app.workspace.getLeaf("tab").openFile(book.file);
      }))
      .addButton((b) => b.setButtonText("Edit").onClick(() => {
        this.close();
        new BookFormModal(this.plugin, book).open();
      }))
      .addButton((b) => b.setButtonText("Delete").setWarning().onClick(() => {
        new ConfirmModal(this.app, "Delete book?", `"${book.title}", including its notes and cover image, will be moved to trash.`, "Delete", async () => {
          if (await this.plugin.deleteBook(book)) this.close();
        }).open();
      }));
  }
  onClose() { this.contentEl.empty(); }
}

/* ---------- add / edit form ---------- */

class BookFormModal extends Modal {
  constructor(plugin, existing) {
    super(plugin.app);
    this.plugin = plugin;
    this.existing = existing; // book object or null
    const b = existing || {};
    this.data = {
      title: b.title || "", author: b.author || "", genre: b.genre || "",
      pages: b.pages ? String(b.pages) : "", rating: b.rating ? String(b.rating) : "",
      started: b.started || "", finished: b.finished || "", vibe: b.vibe || "",
      newCover: null, // { blob, ext } once an image is picked
      removeCover: false,
    };
  }

  onOpen() {
    const { contentEl, data: d } = this;
    this.modalEl.addClass("mbs-modal");
    bindEnterToSave(this, () => this.submit());
    keepAboveKeyboard(this);
    this.setTitle(this.existing ? "Edit book" : "Add a book");

    const form = contentEl.createDiv({ cls: "mbs-form" });
    this.renderCoverPicker(form.createDiv({ cls: "mbs-form-cover" }));
    const fields = form.createDiv({ cls: "mbs-form-fields" });

    new Setting(fields).setName("Title").addText((t) => {
      t.setValue(d.title).onChange((v) => (d.title = v));
      // Delayed until the popup is shown, unless another field was already clicked.
      if (!this.existing) setTimeout(() => { if (!fields.contains(fields.ownerDocument.activeElement)) t.inputEl.focus(); }, 50);
    });
    new Setting(fields).setName("Author").addText((t) => t.setValue(d.author).onChange((v) => (d.author = v)));
    new Setting(fields).setName("Genre").addDropdown((dd) => {
      dd.addOption("", "—");
      const genres = this.plugin.settings.genres;
      genres.forEach((g) => dd.addOption(g, g));
      if (d.genre && !genres.includes(d.genre)) dd.addOption(d.genre, d.genre);
      dd.setValue(d.genre).onChange((v) => (d.genre = v));
    });
    new Setting(fields).setName("Pages").addText((t) => {
      t.inputEl.type = "number"; t.inputEl.min = "1"; t.inputEl.inputMode = "numeric";
      t.setValue(d.pages).onChange((v) => (d.pages = v));
    });
    new Setting(fields).setName("Rating").addDropdown((dd) => {
      dd.addOption("", "Not rated");
      for (let n = 5; n >= 1; n--) dd.addOption(String(n), stars(n));
      dd.setValue(d.rating).onChange((v) => (d.rating = v));
    });
    const date = (name, key) => new Setting(fields).setName(name).addText((t) => {
      t.inputEl.type = "date"; t.inputEl.max = "9999-12-31";
      t.setValue(d[key]).onChange((v) => (d[key] = v));
    });
    date("Date started", "started");
    date("Date finished", "finished");
    new Setting(fields).setName("Overall vibe").setClass("mbs-wide").addText((t) =>
      t.setPlaceholder("Your one-sentence review").setValue(d.vibe).onChange((v) => (d.vibe = v)));

    new Setting(contentEl).setClass("mbs-buttons")
      .addButton((b) => b.setButtonText("Save").setCta().onClick(() => this.submit()))
      .addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()));

    // Paste a screenshot anywhere in the popup. Pasting plain text into a field still works as usual.
    this.doc = this.containerEl.ownerDocument;
    this.onPaste = (e) => {
      const img = firstImage(e.clipboardData);
      if (!img) return;
      if (isTag(e.target, "INPUT") && e.clipboardData.getData("text/plain")) return;
      e.preventDefault();
      this.setCover(img);
    };
    this.doc.addEventListener("paste", this.onPaste);
  }

  renderCoverPicker(el) {
    this.dropEl = el.createDiv({ cls: "mbs-drop", attr: { role: "button", tabindex: "0", "aria-label": "Choose cover image" } });
    this.fileEl = el.createEl("input", { type: "file", cls: "mbs-file", attr: { accept: "image/*", tabindex: "-1" } });
    this.fileEl.addEventListener("change", () => {
      if (this.fileEl.files[0]) this.setCover(this.fileEl.files[0]);
      this.fileEl.value = "";
    });
    this.dropEl.addEventListener("click", () => this.fileEl.click());
    this.dropEl.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault(); e.stopPropagation();
      this.fileEl.click();
    });
    this.dropEl.addEventListener("dragover", (e) => { e.preventDefault(); this.dropEl.addClass("is-over"); });
    this.dropEl.addEventListener("dragleave", () => this.dropEl.removeClass("is-over"));
    this.dropEl.addEventListener("drop", (e) => {
      e.preventDefault(); e.stopPropagation();
      this.dropEl.removeClass("is-over");
      const img = firstImage(e.dataTransfer);
      if (img) this.setCover(img); else new Notice("That isn't an image file.");
    });
    const row = el.createDiv({ cls: "mbs-cover-buttons" });
    row.createEl("button", { text: "Paste" }).addEventListener("click", () => this.pasteFromClipboard());
    this.removeBtn = row.createEl("button", { text: "Remove" });
    this.removeBtn.addEventListener("click", () => {
      this.data.newCover = null;
      this.data.removeCover = true;
      this.drawCover();
    });
    this.drawCover();
  }

  drawCover() {
    this.dropEl.empty();
    if (this.previewUrl) URL.revokeObjectURL(this.previewUrl);
    this.previewUrl = this.data.newCover ? URL.createObjectURL(this.data.newCover.blob) : "";
    const url = this.previewUrl || (this.existing && !this.data.removeCover ? this.plugin.coverUrl(this.existing) : "");
    this.removeBtn.toggle(!!url);
    if (url) { this.dropEl.createEl("img", { attr: { src: url, alt: "Cover" } }); return; }
    setIcon(this.dropEl.createDiv({ cls: "mbs-drop-icon" }), "image-plus");
    this.dropEl.createDiv({ text: "Paste, drop or choose a cover" });
  }

  /* For phones and tablets, where there is no Ctrl/Cmd+V. */
  async pasteFromClipboard() {
    try {
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find((t) => t.startsWith("image/"));
        if (type) return await this.setCover(await item.getType(type));
      }
      new Notice("There is no image on the clipboard.");
    } catch (e) {
      console.error(e);
      new Notice("Could not read the clipboard. Click the cover box to choose an image instead.");
    }
  }

  async setCover(blob) {
    const request = (this.coverRequest = {});
    try {
      const cover = await prepareCover(blob);
      if (request !== this.coverRequest || this.closed) return;
      this.data.newCover = cover;
      this.drawCover();
    } catch (e) {
      console.error(e);
      new Notice("Could not read that image. Try a PNG or JPEG.");
    }
  }

  async submit() {
    if (this.saving) return;
    this.saving = true;
    const ok = await this.plugin.saveBook(this.existing, this.data);
    this.saving = false;
    if (ok) this.close();
  }

  onClose() {
    this.closed = true;
    this.doc.removeEventListener("paste", this.onPaste);
    if (this.previewUrl) URL.revokeObjectURL(this.previewUrl);
    this.contentEl.empty();
  }
}

/* ---------- bookshelf view ---------- */

class BookshelfView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.search = "";
    this.genre = "";
    this.sort = "recent";
  }
  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return "My Bookshelf"; }
  getIcon() { return "library"; }

  async onOpen() {
    this.contentEl.addClass("mbs-view");
    // Phones hide the ribbon, so expose the main action in the view header too.
    this.addAction("plus", "Add book", () => this.plugin.addBook());
    this.refresh();
  }
  async onClose() { this.contentEl.empty(); }

  refresh() {
    const root = this.contentEl;
    if (!this.plugin.getRootPath()) {
      root.empty();
      this.caseEl = null;
      const box = root.createDiv({ cls: "mbs-setup" });
      setIcon(box.createDiv({ cls: "mbs-setup-icon" }), "library");
      box.createEl("h2", { text: "Welcome to your bookshelf" });
      box.createEl("p", { text: "Choose a folder where your book notes and covers will be stored." });
      box.createEl("button", { text: "Choose folder", cls: "mod-cta" })
        .addEventListener("click", () => this.plugin.promptForFolder());
      return;
    }
    // The toolbar is built once, so typing in the search box survives background refreshes.
    if (!this.caseEl) this.renderFrame(root);
    this.books = this.plugin.getBooks();
    this.updateHeader();
    this.drawShelves();
  }

  renderFrame(root) {
    root.empty();
    const header = root.createDiv({ cls: "mbs-header" });
    const titles = header.createDiv();
    titles.createEl("h1", { text: "My Bookshelf" });
    this.statsEl = titles.createDiv({ cls: "mbs-stats" });
    header.createEl("button", { text: "Add book", cls: "mod-cta" })
      .addEventListener("click", () => this.plugin.addBook());

    const bar = root.createDiv({ cls: "mbs-toolbar" });
    const search = bar.createEl("input", { type: "search", placeholder: "Search title, author, vibe…", cls: "mbs-search" });
    search.value = this.search;
    search.addEventListener("input", () => { this.search = search.value; this.drawShelves(); });
    this.genreEl = bar.createEl("select", { cls: "dropdown", attr: { "aria-label": "Filter by genre" } });
    this.genreEl.addEventListener("change", () => { this.genre = this.genreEl.value; this.drawShelves(); });
    const sort = bar.createEl("select", { cls: "dropdown", attr: { "aria-label": "Sort by" } });
    [["recent", "Most recent"], ["title", "Title"], ["author", "Author"], ["rating", "Rating"]]
      .forEach(([value, text]) => sort.createEl("option", { value, text }));
    sort.value = this.sort;
    sort.addEventListener("change", () => { this.sort = sort.value; this.drawShelves(); });

    this.caseEl = root.createDiv({ cls: "mbs-case" });
  }

  updateHeader() {
    const { books } = this;
    const finished = books.filter((b) => b.finished);
    const year = String(new Date().getFullYear());
    const pages = finished.reduce((sum, b) => sum + (b.pages || 0), 0);
    this.statsEl.setText([
      `${books.length} book${books.length === 1 ? "" : "s"}`,
      `${finished.filter((b) => b.finished.startsWith(year)).length} finished in ${year}`,
      `${pages.toLocaleString()} pages read`,
    ].join("  ·  "));

    // Offer only genres that are on the shelf, in the order set in settings.
    const used = new Set(books.map((b) => b.genre).filter(Boolean));
    if (!used.has(this.genre)) this.genre = "";
    const known = this.plugin.settings.genres.filter((g) => used.has(g));
    const extra = [...used].filter((g) => !known.includes(g)).sort();
    this.genreEl.empty();
    this.genreEl.createEl("option", { value: "", text: "All genres" });
    [...known, ...extra].forEach((g) => this.genreEl.createEl("option", { value: g, text: g }));
    this.genreEl.value = this.genre;
  }

  drawShelves() {
    const scrollTop = this.contentEl.scrollTop;
    const el = this.caseEl;
    el.empty();
    const q = this.search.trim().toLowerCase();
    const list = this.books.filter((b) =>
      (!this.genre || b.genre === this.genre) &&
      (!q || [b.title, b.author, b.vibe].some((s) => s.toLowerCase().includes(q))));

    const byTitle = (a, b) => sortTitle(a.title).localeCompare(sortTitle(b.title));
    const recency = (b) => b.finished || b.started || "";
    const sorters = {
      recent: (a, b) => recency(b).localeCompare(recency(a)) || b.file.stat.ctime - a.file.stat.ctime,
      title: byTitle,
      author: (a, b) => (a.author ? 0 : 1) - (b.author ? 0 : 1) || a.author.localeCompare(b.author) || byTitle(a, b),
      rating: (a, b) => (b.rating || 0) - (a.rating || 0) || byTitle(a, b),
    };
    list.sort(sorters[this.sort]);

    for (const shelf of SHELVES) {
      const books = list.filter((b) => shelfOf(b) === shelf.key);
      if (!books.length) continue;
      const board = el.createDiv({ cls: "mbs-board" });
      board.createEl("h2", { cls: "mbs-plaque", text: `${shelf.label} · ${books.length}` });
      const row = el.createDiv({ cls: "mbs-shelf" });
      books.forEach((b) => this.renderSlot(row, b));
    }
    if (!list.length) {
      el.createDiv({ cls: "mbs-board" });
      el.createDiv({ cls: "mbs-shelf" }).createDiv({
        cls: "mbs-empty",
        text: this.books.length ? "No books match your search." : "Your shelves are empty. Add your first book!",
      });
    }
    el.createDiv({ cls: "mbs-filler" }); // bare shelves down to the bottom of the window
    this.contentEl.scrollTop = scrollTop;
  }

  renderSlot(row, book) {
    const label = book.title + (book.author ? " by " + book.author : "") + (book.rating ? `, ${book.rating} out of 5 stars` : "");
    const slot = row.createDiv({ cls: "mbs-slot is-" + shelfOf(book), attr: { role: "button", tabindex: "0", "aria-label": label } });
    renderBook(slot, book, this.plugin.coverUrl(book));
    if (book.rating) slot.createDiv({ cls: "mbs-slot-stars", text: "★".repeat(book.rating) });
    const open = () => new BookModal(this.plugin, book).open();
    slot.addEventListener("click", open);
    slot.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); }
    });
  }
}

/* ---------- settings tab ---------- */

class BookshelfSettingTab extends PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }
  display() {
    const { containerEl, plugin } = this;
    containerEl.empty();
    new Setting(containerEl)
      .setName("Bookshelf folder")
      .setDesc(`${plugin.settings.folder ? `Currently "${plugin.settings.folder}".` : "Not chosen yet."} Changing this does not move books you already added.`)
      .addButton((b) => b.setButtonText("Choose folder").onClick(() => plugin.promptForFolder(() => this.display())));

    let area;
    const save = async (text) => {
      plugin.settings.genres = [...new Set(text.split("\n").map((g) => g.trim()).filter(Boolean))];
      await plugin.saveSettings();
      plugin.queueRefresh();
    };
    new Setting(containerEl)
      .setName("Genres")
      .setDesc("The choices in the Genre list, one per line, in the order you want them. Books keep the genre they already have.")
      .setClass("mbs-genres")
      .addTextArea((t) => {
        area = t;
        t.inputEl.rows = 16;
        t.setValue(plugin.settings.genres.join("\n")).onChange(save);
      });
    new Setting(containerEl)
      .setName("Restore default genres")
      .setDesc("Replaces the list above with the original one.")
      .addButton((b) => b.setButtonText("Restore").onClick(async () => {
        area.setValue(DEFAULT_GENRES.join("\n"));
        await save(DEFAULT_GENRES.join("\n"));
      }));
  }
}

/* ---------- plugin ---------- */

module.exports = class MyBookshelfPlugin extends Plugin {
  async onload() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    this.registerView(VIEW_TYPE, (leaf) => new BookshelfView(leaf, this));
    this.addRibbonIcon("library", "Open My Bookshelf", () => this.activateView());
    this.addCommand({ id: "open-bookshelf", name: "Open bookshelf", callback: () => this.activateView() });
    this.addCommand({ id: "add-book", name: "Add book", callback: () => this.addBook() });
    this.addSettingTab(new BookshelfSettingTab(this.app, this));

    const onChange = (file) => { if (this.isInRoot(file.path)) this.queueRefresh(); };
    this.registerEvent(this.app.metadataCache.on("changed", onChange));
    this.app.workspace.onLayoutReady(() => {
      this.registerEvent(this.app.vault.on("create", onChange));
      this.registerEvent(this.app.vault.on("modify", onChange));
      this.registerEvent(this.app.vault.on("delete", onChange));
      this.registerEvent(this.app.vault.on("rename", (file, old) => {
        if (this.isInRoot(file.path) || this.isInRoot(old)) this.queueRefresh();
      }));
      this.queueRefresh();
    });
  }

  onunload() { clearTimeout(this.refreshTimer); }

  async saveSettings() { await this.saveData(this.settings); }

  /* folders */
  getRootPath() { return this.settings.folder ? normalizePath(this.settings.folder) : ""; }
  isInRoot(path) {
    const root = this.getRootPath();
    return !!root && path.startsWith(root + "/");
  }
  async ensureFolder(path) {
    if (!this.app.vault.getAbstractFileByPath(path)) await this.app.vault.createFolder(path);
    return path;
  }
  promptForFolder(onDone) {
    new FolderModal(this.app, this.settings.folder, async (path) => {
      try {
        await this.ensureFolder(path);
      } catch (e) {
        console.error(e);
        new Notice("Could not create folder: " + e.message);
        return;
      }
      this.settings.folder = path;
      await this.saveSettings();
      this.refreshViews();
      if (onDone) onDone();
    }).open();
  }

  /* views */
  async activateView() {
    let leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      leaf = this.app.workspace.getLeaf("tab");
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    this.app.workspace.revealLeaf(leaf);
  }
  queueRefresh() {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => this.refreshViews(), 300);
  }
  refreshViews() {
    this.app.workspace.getLeavesOfType(VIEW_TYPE).forEach((l) => l.view instanceof BookshelfView && l.view.refresh());
  }
  addBook() {
    const open = () => new BookFormModal(this, null).open();
    if (this.getRootPath()) open(); else this.promptForFolder(open);
  }

  /* reading books */
  getBooks() {
    return this.app.vault.getMarkdownFiles().filter((f) => this.isInRoot(f.path)).flatMap((file) => {
      const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
      if (!fm || fm.type !== BOOK_TYPE) return [];
      return [{
        file,
        title: toText(fm.title) || file.basename,
        author: toText(fm.author),
        genre: toText(fm.genre),
        pages: toPositiveInt(fm.pages),
        rating: toRating(fm.rating),
        started: toDate(fm.date_started),
        finished: toDate(fm.date_finished),
        vibe: toText(fm.vibe),
        cover: toText(fm.cover),
      }];
    });
  }

  /* "cover" is normally a [[link]] to an image in the vault; a web address works too. */
  coverFile(book) {
    const link = book.cover.replace(/^!?\[\[/, "").replace(/\]\]$/, "").split("|")[0].trim();
    const file = link && this.app.metadataCache.getFirstLinkpathDest(link, book.file.path);
    return file instanceof TFile ? file : null;
  }
  coverUrl(book) {
    if (/^https?:\/\//i.test(book.cover)) return book.cover;
    const file = this.coverFile(book);
    return file ? this.app.vault.getResourcePath(file) : "";
  }

  /* writing books */

  /* Compares names case-insensitively, because most disks do. */
  uniquePath(dir, name, ext, ignore) {
    const folder = this.app.vault.getAbstractFileByPath(dir);
    const taken = new Set(((folder && folder.children) || []).filter((f) => f !== ignore).map((f) => f.name.toLowerCase()));
    let candidate = `${name}.${ext}`;
    for (let n = 2; taken.has(candidate.toLowerCase()); n++) candidate = `${name} (${n}).${ext}`;
    return normalizePath(`${dir}/${candidate}`);
  }

  async saveBook(existing, d) {
    const title = d.title.trim();
    if (!title) { new Notice("Please enter a title."); return false; }
    if (d.started && d.finished && d.finished < d.started) {
      new Notice("The finish date is before the start date.");
      return false;
    }
    const name = fileNameFor(title);
    let newCover = null;
    try {
      const root = await this.ensureFolder(this.getRootPath());
      if (d.newCover) {
        const dir = await this.ensureFolder(`${root}/Covers`);
        newCover = await this.app.vault.createBinary(this.uniquePath(dir, name, d.newCover.ext), await d.newCover.blob.arrayBuffer());
      }
      // Blank properties are kept so they can also be filled in from the note itself.
      const apply = (fm) => {
        fm.type = BOOK_TYPE;
        fm.title = title;
        fm.author = d.author.trim() || null;
        fm.genre = d.genre || null;
        fm.pages = toPositiveInt(d.pages);
        fm.rating = toRating(d.rating);
        fm.date_started = d.started || null;
        fm.date_finished = d.finished || null;
        fm.vibe = d.vibe.trim() || null;
        if (newCover) fm.cover = `[[${newCover.path}]]`;
        else if (d.removeCover || !("cover" in fm)) fm.cover = null;
      };
      if (!existing) {
        const fm = {};
        apply(fm);
        const dir = await this.ensureFolder(`${root}/Books`);
        await this.app.vault.create(this.uniquePath(dir, name, "md"), `---\n${stringifyYaml(fm)}---\n`);
        return true;
      }
      const oldCover = newCover || d.removeCover ? this.coverFile(existing) : null;
      await this.app.fileManager.processFrontMatter(existing.file, apply);
      newCover = null; // now in use by the note, so keep it even if a later step fails
      if (name !== fileNameFor(existing.title)) {
        await this.app.fileManager.renameFile(existing.file, this.uniquePath(existing.file.parent.path, name, "md", existing.file));
      }
      await this.trashCover(oldCover, existing.file);
      return true;
    } catch (e) {
      console.error(e);
      new Notice("Could not save book: " + e.message);
      if (newCover) await this.app.fileManager.trashFile(newCover).catch(console.error);
      return false;
    }
  }

  async deleteBook(book) {
    try {
      const cover = this.coverFile(book);
      await this.app.fileManager.trashFile(book.file);
      await this.trashCover(cover, book.file);
      return true;
    } catch (e) {
      console.error(e);
      new Notice("Could not delete book: " + e.message);
      return false;
    }
  }

  /* Cleans up a cover no longer used, but only ones this plugin stored and no other book shows. */
  async trashCover(cover, owner) {
    if (!cover || !cover.path.startsWith(`${this.getRootPath()}/Covers/`)) return;
    if (this.getBooks().some((b) => b.file !== owner && this.coverFile(b) === cover)) return;
    await this.app.fileManager.trashFile(cover);
  }
};
