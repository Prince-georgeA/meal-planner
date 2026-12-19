<template>
  <div class="list-view">

    <!-- ── One-time database update (until the new tables exist) ── -->
    <section v-if="!store.restockReady" class="card setup-card">
      <h2 class="card-title">🛠️ One-time database update</h2>
      <p class="card-sub setup-text">
        The shopping list needs a few new tables in your Supabase database.
        This only <strong>adds</strong> tables — your recipes, weeks and stores aren't touched.
      </p>
      <ol class="setup-steps">
        <li>Tap <strong>Copy SQL</strong>.</li>
        <li>Open the <a :href="sqlEditorUrl" target="_blank" rel="noopener">Supabase SQL editor</a>, paste it and press <strong>Run</strong>.</li>
        <li>Come back and tap <strong>I've run it</strong>.</li>
      </ol>
      <div class="setup-actions">
        <button class="btn btn-primary" @click="copySql">{{ copied ? '✓ Copied' : '📋 Copy SQL' }}</button>
        <button class="btn btn-ghost" @click="recheck" :disabled="checking">{{ checking ? 'Checking…' : "I've run it" }}</button>
      </div>
      <details class="sql-preview">
        <summary>Show the SQL</summary>
        <pre>{{ RESTOCK_SQL }}</pre>
      </details>
    </section>

    <!-- ── "List was cleared" notice (for a day, until undone or dismissed) ── -->
    <div v-if="store.resetNotice" class="reset-notice" role="status">
      <span class="reset-notice-text">
        🔄 {{ store.resetNotice.auto
          ? `List cleared automatically — nothing changed for ${store.resetNotice.days} days.`
          : 'List cleared.' }}
      </span>
      <button class="btn btn-ghost btn-xs" @click="store.undoReset()">↩ Undo</button>
      <button class="reset-notice-x" @click="store.dismissReset()" aria-label="Dismiss">✕</button>
    </div>

    <!-- ── Shopping list ── -->
    <section class="card">
      <div class="card-head list-head">
        <h1 class="list-count">
          <template v-if="store.shoppingList.length">🛒 <strong>{{ store.shoppingList.length }}</strong> to buy</template>
          <template v-else>🛒 Nothing to buy yet</template>
        </h1>
        <div class="head-actions">
          <!-- Refresh: changes from other phones normally appear on their own; this is the backup -->
          <button
            v-if="store.restockReady"
            class="refresh-btn"
            :class="{ spinning: store.refreshing }"
            @click="refresh"
            :title="liveTitle"
            :aria-label="liveTitle"
          >
            <span class="refresh-icon" aria-hidden="true">↻</span>
            <span class="live-dot" :class="store.liveStatus" aria-hidden="true"></span>
          </button>
          <button
            v-if="store.shoppingList.length"
            class="btn btn-whatsapp"
            @click="shareWhatsApp"
          >📱 WhatsApp</button>
        </div>
      </div>

      <!-- Quick add (own component: typing doesn't redraw this whole page) -->
      <QuickAdd v-if="store.restockReady" />

      <!-- Empty -->
      <div v-if="!store.shoppingList.length && store.restockReady" class="list-empty">
        Tap what's running low below, or tick ingredients in a week's meals —
        they all land here, merged, until you mark them bought.
      </div>

      <!-- Grouped by store -->
      <div v-for="g in store.shoppingByStore" :key="g.store?.id || 'none'" class="store-group">
        <div class="store-head">
          <span class="store-dot" :style="{ background: g.store?.color || '#bbb' }" />
          <span class="store-name">{{ g.store ? `${g.store.emoji} ${g.store.name}` : '🛍️ No store set' }}</span>
          <span class="store-count">{{ g.items.length }}</span>
          <button class="store-done" @click="store.markStoreBought(g.store?.id ?? null)">✓ All bought</button>
        </div>

        <div v-for="sec in g.sections" :key="sec.section" class="sec-block">
        <p v-if="g.showSections" class="list-sec">{{ sec.section }}</p>
        <ul class="items">
          <li v-for="it in sec.items" :key="it.key" class="item" :class="{ editing: editingKey === it.key }">
            <button class="bought-btn" @click="store.markBought(it.key)" :aria-label="`Mark ${it.name} bought`">
              <span class="bought-tick">✓</span>
            </button>
            <div class="item-main" @click="toggleEdit(it)">
              <div class="item-line">
                <span class="item-name">{{ it.name }}</span>
                <span v-if="it.note" class="item-note">{{ it.note }}</span>
                <span v-if="it.from.length" class="item-from">for {{ it.from.join(', ') }}</span>
              </div>
              <!-- Tap an item: its note box -->
              <form v-if="editingKey === it.key" class="note-edit" @submit.prevent="closeEdit" @click.stop>
                <input
                  class="form-input"
                  v-model="noteDraft"
                  placeholder="Note, e.g. 2 packets"
                  ref="noteInput"
                  enterkeyhint="done"
                  @blur="saveDraft(it)"
                />
                <button type="submit" class="btn btn-primary btn-xs">Done</button>
              </form>
            </div>
            <!-- Store tag: tap to move the item to another store's group -->
            <StorePill
              class="item-store"
              :model-value="it.storeId"
              :stores="store.stores"
              @update:model-value="id => changeStore(it, id)"
            />
            <!-- Not in Running low yet (and has a store): ＋ picks a category and adds it there -->
            <CategoryAdd
              v-if="it.storeId && !stapleKeys.has(it.key)"
              :item-name="it.name"
              :sections="sectionNames"
              @pick="sec => addToRunningLow(it, sec)"
            />
          </li>
        </ul>
        </div>
      </div>

      <!-- Recently bought -->
      <details v-if="store.recentlyBought.length" class="recent">
        <summary>Recently bought ({{ store.recentlyBought.length }}) — tap to undo a mistake</summary>
        <ul>
          <li v-for="b in store.recentlyBought" :key="b.id">
            <span class="recent-name">{{ b.name }}</span>
            <button class="btn btn-ghost btn-xs" @click="store.undoBought(b.id)">↩ Put back</button>
          </li>
        </ul>
      </details>

      <!-- Notes (last section of the list) -->
      <div v-if="store.restockReady" class="notes">
        <label class="notes-label" for="list-notes">📝 Notes</label>
        <textarea
          id="list-notes"
          ref="notesRef"
          class="form-input notes-input"
          :value="store.listNotes"
          @input="onNotes"
          rows="2"
          placeholder="Anything else — e.g. check the specials, birthday card for Mum…"
        ></textarea>
        <p class="notes-hint">Shared with everyone using the list · included in the WhatsApp message</p>
      </div>

      <!-- Start fresh -->
      <div v-if="store.restockReady && (store.shoppingList.length || store.recentlyBought.length || store.listNotes.trim())" class="fresh">
        <template v-if="!confirmReset">
          <button class="fresh-btn" @click="confirmReset = true">🔄 Start fresh</button>
          <span class="fresh-hint">
            {{ autoDays ? `Clears itself after ${autoDays} days with no changes` : 'Auto-clear is off' }} · ⚙️ to change
          </span>
        </template>
        <div v-else class="fresh-confirm">
          <span>Clear all {{ store.shoppingList.length }} item{{ store.shoppingList.length !== 1 ? 's' : '' }}, ticks and bought history?</span>
          <div class="fresh-actions">
            <button class="btn btn-ghost btn-xs" @click="confirmReset = false">Cancel</button>
            <button class="btn btn-primary btn-xs" @click="doReset">Clear list</button>
          </div>
        </div>
      </div>
    </section>

    <!-- ── Restock ── -->
    <section v-if="store.restockReady" class="card">
      <div class="card-head">
        <div>
          <h2 class="card-title">🧺 Running low?</h2>
          <p class="card-sub">Tap anything that's run out at home to add it to the list.</p>
        </div>
        <button class="btn btn-ghost" @click="editing = !editing">{{ editing ? 'Done' : '✏️ Edit' }}</button>
      </div>

      <div v-if="!store.staplesBySection.length && !editing" class="list-empty">
        No regular items yet. Tap <strong>✏️ Edit</strong> to add the things you buy most weeks.
      </div>

      <div
        v-for="(sec, si) in store.staplesBySection"
        :key="sec.section"
        class="section"
        :class="{ 'section-editing': editing }"
      >
        <!-- Normal: just the name -->
        <p v-if="!editing" class="section-name">{{ sec.section }}</p>

        <!-- Edit: rename / move / delete the category -->
        <div v-else class="section-bar">
          <form v-if="renaming === sec.section" class="section-rename" @submit.prevent="saveRename(sec.section)">
            <input
              class="form-input"
              v-model="renameDraft"
              ref="renameInput"
              enterkeyhint="done"
              @keydown.esc="renaming = null"
              @blur="saveRename(sec.section)"
              aria-label="Category name"
            />
          </form>
          <template v-else-if="deleting === sec.section">
            <span class="section-confirm">
              Delete <strong>{{ sec.section }}</strong> and its {{ sec.items.length }} item{{ sec.items.length !== 1 ? 's' : '' }}?
            </span>
            <button class="btn btn-ghost btn-xs" @click="deleting = null">Cancel</button>
            <button class="btn btn-danger btn-xs sec-delete-yes" @click="confirmDelete(sec.section)">Delete</button>
          </template>
          <template v-else>
            <button class="section-name section-name-btn" @click="startRename(sec.section)" title="Rename">
              {{ sec.section }} <span class="sec-pencil">✏️</span>
            </button>
            <span class="sec-tools">
              <button class="sec-btn" :disabled="si === 0" @click="store.moveSection(sec.section, -1)" :aria-label="`Move ${sec.section} up`">▲</button>
              <button class="sec-btn" :disabled="si === store.staplesBySection.length - 1" @click="store.moveSection(sec.section, 1)" :aria-label="`Move ${sec.section} down`">▼</button>
              <button class="sec-btn sec-del" @click="deleting = sec.section" :aria-label="`Delete ${sec.section}`">🗑</button>
            </span>
          </template>
        </div>
        <div class="chips">
          <div
            v-for="s in sec.items"
            :key="s.id"
            class="chip"
            :class="{ on: !editing && onList.has(s.key), editing, 'has-store': editing || onList.has(s.key) }"
          >
            <!-- Tap the name: on the list / off the list -->
            <button
              v-if="!editing"
              class="chip-name"
              type="button"
              @click="onChipTap(s)"
              :aria-pressed="onList.has(s.key)"
            ><span v-if="onList.has(s.key)">✓ </span>{{ s.name }}</button>
            <span v-else class="chip-name chip-name-static">{{ s.name }}</span>

            <!-- Store: shown once the item is on the list (or while editing); tap to change -->
            <StorePill
              v-if="editing || onList.has(s.key)"
              class="chip-store"
              :model-value="store.storeForName(s.name)"
              :stores="store.stores"
              @update:model-value="id => store.setStoreForName(s.name, id)"
            />

            <!-- Note: a small box right inside the item. Tap it only if you want a note;
                 it saves by itself (Enter, or tapping anywhere else) — nothing to close. -->
            <!-- The wrapper sizes itself to the text, so the box is exactly as wide as
                 what's typed (no blank space after it) -->
            <span
              v-if="!editing && onList.has(s.key)"
              class="chip-note-fit"
              :class="{ 'has-note': !!(noteDrafts[s.key] ?? store.getNote(s.name)) }"
              :data-text="(noteDrafts[s.key] ?? store.getNote(s.name)) || '＋ note'"
            >
              <input
                class="chip-note-input"
                size="1"
                :value="noteDrafts[s.key] ?? store.getNote(s.name)"
                placeholder="＋ note"
                enterkeyhint="done"
                autocomplete="off"
                autocapitalize="off"
                spellcheck="false"
                :aria-label="`Note for ${s.name}`"
                @input="e => { noteDrafts[s.key] = e.target.value }"
                @keydown.enter.prevent="e => e.target.blur()"
                @keydown.esc="e => { delete noteDrafts[s.key]; e.target.blur() }"
                @blur="saveInlineNote(s)"
              />
            </span>

            <button
              v-if="editing"
              class="chip-remove"
              type="button"
              @click="store.removeStaple(s.id)"
              :aria-label="`Remove ${s.name}`"
              title="Remove from this list"
            >✕</button>
          </div>
        </div>
      </div>

      <form v-if="editing" class="staple-add" @submit.prevent="addStaple">
        <input class="form-input" v-model="stapleName" placeholder="Item (e.g. Curd)" />
        <input class="form-input" v-model="stapleSection" list="section-suggestions" placeholder="Group (e.g. Dairy)" />
        <datalist id="section-suggestions">
          <option v-for="sec in store.staplesBySection" :key="sec.section" :value="sec.section" />
        </datalist>
        <button class="btn btn-primary" type="submit" :disabled="!stapleName.trim()">＋ Add</button>
      </form>
      <p v-if="editing" class="edit-hint">Tap a store to change where you usually buy that item. Tap ✕ to remove an item. Tap a category's name to rename it; ▲ ▼ to reorder; 🗑 to delete it.</p>
    </section>
  </div>
</template>

<script setup>
import { ref, reactive, computed, nextTick, watch, onMounted, onBeforeUnmount } from 'vue'
import { useMealStore } from '../stores/mealStore.js'
import { loadStoredCredentials } from '../lib/supabase.js'
import RESTOCK_SQL from '../lib/schema_restock.sql?raw'
import StorePill from './StorePill.vue'
import QuickAdd from './QuickAdd.vue'
import CategoryAdd from './CategoryAdd.vue'

const store = useMealStore()

const editing = ref(false)
const onList = computed(() => store.shoppingKeys)

// ── Category editing ──
const renaming = ref(null)
const renameDraft = ref('')
const renameInput = ref(null)
const deleting = ref(null)
async function startRename(name) {
  deleting.value = null
  renaming.value = name
  renameDraft.value = name
  await nextTick()
  const el = Array.isArray(renameInput.value) ? renameInput.value[0] : renameInput.value
  el?.focus(); el?.select()
}
function saveRename(name) {
  if (renaming.value !== name) return
  store.renameSection(name, renameDraft.value)
  renaming.value = null
}
function confirmDelete(name) {
  store.deleteSection(name)
  deleting.value = null
}

// ── Notes: grow the box with its text ──
const notesRef = ref(null)
function fitNotes() {
  const el = notesRef.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${Math.min(el.scrollHeight + 2, 320)}px`
}
function onNotes(e) {
  store.setListNotes(e.target.value)
  fitNotes()
}
watch(() => store.listNotes, () => nextTick(fitNotes))
onMounted(() => nextTick(fitNotes))
const confirmReset = ref(false)
const autoDays = computed(() => Number(store.listSettings?.autoResetDays) || 0)
async function doReset() {
  confirmReset.value = false
  await store.resetList()
}
const stapleName = ref('')
const stapleSection = ref('')
const editingKey = ref(null)
const noteDraft = ref('')
const noteInput = ref(null)

// ── Running low: tap the name to add/remove; type a note in the small box beside it ──
const noteDrafts = reactive({})    // { key: text being typed } until it's saved

function saveInlineNote(s) {
  const draft = noteDrafts[s.key]
  if (draft === undefined) return
  delete noteDrafts[s.key]
  if (draft.trim() !== store.getNote(s.name)) store.setNote(s.name, draft)
}

function onChipTap(s) {
  if (store.isNeeded(s.name)) {
    // Take it off the list — its note goes too (unless a meal still needs the item)
    store.toggleNeeded(s.name)
    delete noteDrafts[s.key]
    if (!store.shoppingKeys.has(s.key) && store.getNote(s.name)) store.setNote(s.name, '')
    return
  }
  if (onList.value.has(s.key)) {
    const from = store.shoppingList.find(i => i.key === s.key)?.from || []
    store.showToast(`${s.name} is on the list for ${from.join(', ') || 'a meal'} — untick it there to remove it`, 'info')
    return
  }
  store.toggleNeeded(s.name)
}

function addStaple() {
  const s = store.addStaple(stapleName.value, stapleSection.value)
  if (s) stapleName.value = ''
}

// ── Tap an item → note box + store picker under it ──
let _editItem = null
async function toggleEdit(it) {
  if (editingKey.value === it.key) { closeEdit(); return }
  closeEdit()
  _editItem = it
  editingKey.value = it.key
  noteDraft.value = it.note || ''
  await nextTick()
  const el = Array.isArray(noteInput.value) ? noteInput.value[0] : noteInput.value
  el?.focus()
}
/** Save the note (keeps the box open, so the store can still be changed). */
function saveDraft(it) {
  if (editingKey.value !== it.key) return
  if ((noteDraft.value || '').trim() !== (it.note || '')) store.setNote(it.name, noteDraft.value)
}
function closeEdit() {
  if (_editItem) saveDraft(_editItem)
  _editItem = null
  editingKey.value = null
}
// ── Add a shopping list item to Running low ──
const stapleKeys = computed(() => new Set(store.staples.map(s => s.key)))
const sectionNames = computed(() => store.staplesBySection.map(g => g.section))
function addToRunningLow(it, section) {
  if (store.addStaple(it.name, section)) {
    store.showToast(`${it.name} added to Running low · ${section}`, 'success')
  }
}

function changeStore(it, id) {
  if (editingKey.value === it.key) closeEdit()
  store.setStoreForName(it.name, id)
}
// Tapping anywhere outside the open item (or its store menu) closes it
function onOutsideTap(e) {
  if (!editingKey.value) return
  if (e.target.closest?.('.item.editing, .store-popover-fixed')) return
  closeEdit()
}
onMounted(() => document.addEventListener('pointerdown', onOutsideTap, true))
onBeforeUnmount(() => document.removeEventListener('pointerdown', onOutsideTap, true))

// ── One-time update helpers ──
const copied = ref(false)
const checking = ref(false)
const sqlEditorUrl = computed(() => {
  try {
    const ref_ = new URL(loadStoredCredentials().url).hostname.split('.')[0]
    return `https://supabase.com/dashboard/project/${ref_}/sql/new`
  } catch { return 'https://supabase.com/dashboard' }
})
async function copySql() {
  try { await navigator.clipboard.writeText(RESTOCK_SQL) } catch {
    const ta = document.createElement('textarea'); ta.value = RESTOCK_SQL
    document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove()
  }
  copied.value = true
  setTimeout(() => { copied.value = false }, 2500)
}
async function recheck() {
  checking.value = true
  await store.initFromServer()
  checking.value = false
  store.showToast(store.restockReady ? 'Database updated — you’re all set!' : 'Tables not found yet — did the SQL run without errors?',
                  store.restockReady ? 'success' : 'error')
}

// ── Refresh / live status ──
const liveTitle = computed(() => ({
  live: 'Live: changes from other phones appear automatically. Tap to refresh now.',
  connecting: 'Connecting for live updates… Tap to refresh now.',
  polling: 'Live updates unavailable, checking every 15 seconds. Tap to refresh now.',
  off: 'Tap to refresh',
}[store.liveStatus] || 'Tap to refresh'))
async function refresh() {
  await store.manualRefresh()
  store.showToast('Up to date', 'success')
}

function shareWhatsApp() {
  window.open(`https://wa.me/?text=${store.buildWhatsAppText()}`, '_blank', 'noopener')
}
</script>

<style scoped>
.list-view {
  max-width: 760px;
  margin: 0 auto;
  padding: 20px 16px 80px;
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.card {
  background: var(--warm-white);
  border: 1px solid var(--parchment);
  border-radius: var(--radius-lg);
  padding: 18px;
  box-shadow: 0 2px 12px var(--shadow-sm);
}
.card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
}
.card-title {
  font-family: var(--font-display);
  font-size: 22px;
  color: var(--charcoal);
  line-height: 1.2;
}
.card-sub { font-size: 13px; color: var(--brown-lt); margin-top: 4px; }

.head-actions { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.list-head { align-items: center; margin-bottom: 10px; }
.list-count { font-family: var(--font-body); font-size: 17px; font-weight: 500; color: var(--brown-mid); }
.list-count strong { color: var(--charcoal); font-size: 19px; }
.refresh-btn {
  position: relative;
  width: 36px; height: 36px;
  border-radius: 50%;
  border: 1px solid var(--parchment-dark);
  background: #fff;
  color: var(--brown-mid);
  cursor: pointer;
  display: inline-flex; align-items: center; justify-content: center;
  font-size: 20px; line-height: 1;
}
.refresh-btn:hover { border-color: var(--sage); color: var(--sage); }
.refresh-icon { display: inline-block; }
.refresh-btn.spinning .refresh-icon { animation: spin 0.8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.live-dot {
  position: absolute; top: 3px; right: 3px;
  width: 9px; height: 9px; border-radius: 50%;
  border: 2px solid #fff; background: #bbb;
}
.live-dot.live { background: #3cb371; }
.live-dot.connecting { background: #e0b13a; }
.live-dot.polling { background: #e0903a; }

.btn-whatsapp {
  background: #25d366;
  color: #fff;
  border: none;
  white-space: nowrap;
  padding: 8px 14px;
  font-size: 14px;
}
.btn-whatsapp:hover { background: #1ebe5a; }
.btn-xs { padding: 4px 10px; font-size: 12px; }

.quick-add { display: flex; gap: 8px; margin-bottom: 14px; }
.quick-add .form-input { flex: 1; }

.list-empty {
  font-size: 14px;
  color: var(--brown-mid);
  background: var(--cream);
  border: 1px dashed var(--parchment-dark);
  border-radius: var(--radius-md);
  padding: 14px;
  line-height: 1.5;
}

/* ── Store groups ── */
.store-group + .store-group { margin-top: 12px; }
.store-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 3px 2px 5px;
  border-bottom: 1px solid var(--parchment);
}
.store-dot { width: 10px; height: 10px; border-radius: 50%; flex-shrink: 0; }
.store-name { font-weight: 600; font-size: 14px; color: var(--charcoal); }
.store-count {
  font-size: 11px;
  background: var(--parchment);
  color: var(--brown-mid);
  border-radius: 10px;
  padding: 1px 8px;
}
.store-done {
  margin-left: auto;
  background: none;
  border: 1px solid var(--parchment-dark);
  border-radius: 14px;
  padding: 3px 10px;
  font-size: 12px;
  color: var(--sage);
  cursor: pointer;
}
.store-done:hover { background: var(--sage-bg); }

.items { list-style: none; }
/* Category heading inside a store */
.list-sec {
  margin: 6px 0 0 32px;             /* lines up with the item names */
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--brown-lt);
}
.item {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 38px;               /* compact, still an easy finger target */
  padding: 2px 2px;
}
/* …only between categories inside a store */
.sec-block + .sec-block { border-top: 1px solid var(--parchment); margin-top: 4px; }

.bought-btn {
  position: relative;
  z-index: 1;                     /* its tap area sits above the name and the next row */
  width: 22px; height: 22px;
  border-radius: 50%;
  border: 2px solid var(--parchment-dark);
  background: #fff;
  flex-shrink: 0;
  cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  transition: all 0.15s;
}
.bought-btn::before {             /* bigger invisible tap area than the circle */
  content: ''; position: absolute; inset: -11px;      /* 22px circle → 40px tap area */
}
.bought-tick { color: transparent; font-size: 12px; font-weight: 700; }
/* The ✓ preview shows while your finger is pressing, or on hover with a mouse.
   (Phones keep "hover" on the spot last tapped, so the next item sliding into
   that spot used to show a ✓ it didn't have.) */
.bought-btn:active { border-color: var(--sage); background: var(--sage-bg); }
.bought-btn:active .bought-tick { color: var(--sage); }
@media (hover: hover) and (pointer: fine) {
  .bought-btn:hover { border-color: var(--sage); background: var(--sage-bg); }
  .bought-btn:hover .bought-tick { color: var(--sage); }
}

.item-main { flex: 1; min-width: 0; cursor: text; }
.item-line { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 8px; }
.item-name { font-size: 15px; font-weight: 500; color: var(--charcoal); }
.item-note { font-size: 13px; color: var(--terracotta); }
.item-note::before { content: '· '; color: var(--brown-lt); }
.item-from { font-size: 12px; color: var(--brown-lt); }
.item-store { flex-shrink: 0; }
.item-store :deep(.store-pill) { font-size: 12px; padding: 3px 9px; }   /* a little slimmer in the list */
.note-edit { display: flex; align-items: center; gap: 6px; margin: 4px 0 6px; }
.note-edit .form-input { flex: 1; min-width: 0; padding: 6px 10px; font-size: 13px; }

.recent { margin-top: 16px; font-size: 13px; color: var(--brown-mid); }
.recent summary { cursor: pointer; padding: 6px 0; }
.recent ul { list-style: none; margin-top: 6px; }
.recent li {
  display: flex; align-items: center; justify-content: space-between;
  padding: 5px 0; border-bottom: 1px solid rgba(237,224,204,0.5);
}
.recent-name { text-decoration: line-through; color: var(--brown-lt); }

/* ── Restock chips ── */
.section + .section { margin-top: 12px; }
/* Category tools (Edit mode) */
.section-bar { display: flex; align-items: center; gap: 6px; margin-bottom: 6px; min-height: 30px; flex-wrap: wrap; }
.section-name-btn {
  background: none; border: none; padding: 4px 0; margin: 0; cursor: pointer;
  font-family: inherit; text-align: left;
}
.sec-pencil { font-size: 11px; opacity: 0.7; text-transform: none; letter-spacing: 0; }
.sec-tools { margin-left: auto; display: inline-flex; gap: 4px; }
.sec-btn {
  width: 30px; height: 30px; border-radius: 8px;
  border: 1px solid var(--parchment-dark); background: #fff; color: var(--brown-mid);
  font-size: 12px; cursor: pointer; display: inline-flex; align-items: center; justify-content: center;
}
.sec-btn:disabled { opacity: 0.3; cursor: default; }
.sec-btn:not(:disabled):hover { border-color: var(--sage); color: var(--sage); }
.sec-del:hover { border-color: var(--terracotta) !important; }
.section-rename { flex: 1; }
.section-rename .form-input { padding: 6px 10px; font-size: 14px; }
.section-confirm { flex: 1; font-size: 13px; color: var(--charcoal); }
.btn-danger { background: var(--terracotta, #c4552e); color: #fff; border: none; }
.section-editing { padding: 8px 0; border-top: 1px dashed var(--parchment); }
.section-editing:first-of-type { border-top: none; }

/* Note box inside a Running low item.
   .chip-note-fit is a 1-cell grid holding the input and an invisible copy of its
   text; the copy sets the width, so the box hugs the text exactly. */
.chip-note-fit {
  display: inline-grid;
  margin-left: 3px;
  max-width: 11.5em;
  min-width: 0;
  border: 1px dashed var(--parchment-dark);
  border-radius: 12px;
  background: #fff;
  font-family: var(--font-body);
  font-size: 13.5px;              /* same as the item names */
}
.chip-note-fit::after,
.chip-note-input {
  grid-area: 1 / 1;
  padding: 3px 9px;
  font: inherit;
  line-height: 20px;
}
.chip-note-fit::after {
  content: attr(data-text);
  visibility: hidden;
  white-space: pre;
  padding-right: 11px;            /* just room for the cursor */
  overflow: hidden;
}
.chip-note-input {
  width: 100%;
  min-width: 0;
  border: none;
  background: transparent;
  color: var(--terracotta);
  outline: none;
  text-overflow: ellipsis;
}
.chip-note-input::placeholder { color: var(--brown-lt); opacity: 0.8; }
.chip-note-fit.has-note { border-style: solid; border-color: var(--terracotta); background: #fff6e8; }
.chip-note-fit:focus-within { border-style: solid; border-color: var(--sage); box-shadow: 0 0 0 2px rgba(122, 154, 110, 0.25); }

/* Notes */
.notes { margin-top: 16px; }
.notes-label { display: block; font-size: 13px; font-weight: 600; color: var(--charcoal); margin-bottom: 6px; }
.notes-input { width: 100%; resize: none; min-height: 60px; line-height: 1.5; font-size: 14px; font-family: var(--font-body); }
.notes-hint { font-size: 11.5px; color: var(--brown-lt); margin-top: 4px; }

.section-name {
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--brown-lt);
  font-weight: 600;
  margin-bottom: 6px;
}
.chips { display: flex; flex-wrap: wrap; gap: 7px; }
.chip {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  border: 1px solid var(--parchment-dark);
  background: #fff;
  color: var(--charcoal);
  border-radius: 18px;
  padding: 0;
  font-size: 13.5px;
  font-family: var(--font-body);
  transition: background-color 0.15s, border-color 0.15s, color 0.15s;  /* size changes instantly */
}
.chip:hover { border-color: var(--sage-lt); }
.chip.has-store { padding-right: 5px; }
.chip.on { background: var(--sage-bg, #eef4ea); border-color: var(--sage); }
.chip.on .chip-name { color: var(--sage); font-weight: 600; }
.chip.editing { border-style: dashed; }
.chip-name {
  background: none;
  border: none;
  font: inherit;
  color: inherit;
  cursor: pointer;
  padding: 7px 13px;          /* whole button is the tap target */
}
.chip.has-store .chip-name { padding: 7px 6px 7px 13px; }
.chip-name-static { cursor: default; }
.chip-store :deep(.store-pill) { font-size: 11px; padding: 2px 8px; min-height: 22px; }
.chip-remove {
  background: none;
  border: none;
  color: var(--brown-lt);
  font-size: 12px;
  padding: 4px 6px;
  cursor: pointer;
  border-radius: 50%;
}
.chip-remove:hover { color: var(--terracotta); background: rgba(196, 85, 46, 0.08); }

.staple-add { display: flex; gap: 8px; margin-top: 16px; flex-wrap: wrap; }
.staple-add .form-input { flex: 1 1 140px; }
.edit-hint { font-size: 12px; color: var(--brown-lt); margin-top: 8px; }

.setup-card { border-color: var(--mustard, #d4a017); background: #fffaf0; }
.setup-text { margin-bottom: 10px; }
.setup-steps { font-size: 14px; color: var(--brown-mid); padding-left: 20px; line-height: 1.7; margin-bottom: 12px; }
.setup-steps a { color: var(--terracotta); }
.setup-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.sql-preview { margin-top: 12px; font-size: 12px; color: var(--brown-lt); }
.sql-preview pre {
  margin-top: 6px; max-height: 220px; overflow: auto; white-space: pre;
  background: var(--cream); border: 1px solid var(--parchment); border-radius: 8px; padding: 10px; font-size: 11px;
}

/* ── Reset ── */
.reset-notice {
  display: flex; align-items: center; gap: 8px;
  background: #eef4ea; border: 1px solid var(--sage-lt, #a9c4a0);
  border-radius: var(--radius-md, 10px); padding: 10px 12px;
  font-size: 13.5px; color: var(--charcoal);
}
.reset-notice-text { flex: 1; }
.reset-notice-x { background: none; border: none; color: var(--brown-lt); cursor: pointer; font-size: 13px; padding: 4px; }
.fresh {
  margin-top: 16px; padding-top: 12px; border-top: 1px dashed var(--parchment-dark);
  display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
}
.fresh-btn {
  background: none; border: 1px solid var(--parchment-dark); border-radius: 16px;
  padding: 5px 12px; font-size: 13px; color: var(--brown-mid); cursor: pointer; font-family: var(--font-body);
}
.fresh-btn:hover { border-color: var(--terracotta); color: var(--terracotta); }
.fresh-hint { font-size: 11.5px; color: var(--brown-lt); }
.fresh-confirm { width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; font-size: 13.5px; color: var(--charcoal); }
.fresh-actions { display: flex; gap: 6px; }

@media (max-width: 480px) {
  .card { padding: 14px; }
  .card-title { font-size: 19px; }
}
</style>
