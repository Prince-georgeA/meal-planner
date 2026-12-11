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
      <div class="card-head">
        <div>
          <h1 class="card-title">🛒 Shopping list</h1>
          <p class="card-sub" v-if="store.shoppingList.length">
            {{ store.shoppingList.length }} item{{ store.shoppingList.length !== 1 ? 's' : '' }} to buy · tap ○ when bought
          </p>
          <p class="card-sub" v-else>Nothing to buy yet</p>
        </div>
        <button
          v-if="store.shoppingList.length"
          class="btn btn-whatsapp"
          @click="shareWhatsApp"
        >📱 WhatsApp</button>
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

        <ul class="items">
          <li v-for="it in g.items" :key="it.key" class="item">
            <button class="bought-btn" @click="store.markBought(it.key)" :aria-label="`Mark ${it.name} bought`">
              <span class="bought-tick">✓</span>
            </button>
            <div class="item-main" @click="startNote(it)">
              <div class="item-name">{{ it.name }}</div>
              <div class="item-meta" v-if="it.from.length || it.note">
                <span v-if="it.note" class="item-note">📝 {{ it.note }}</span>
                <span v-if="it.from.length" class="item-from">for {{ it.from.join(', ') }}</span>
              </div>
              <form v-if="editingKey === it.key" class="note-edit" @submit.prevent="saveNote(it)" @click.stop>
                <input
                  class="form-input"
                  v-model="noteDraft"
                  placeholder="Note, e.g. 2 packets / ripe ones"
                  ref="noteInput"
                  enterkeyhint="done"
                  @blur="saveNote(it)"
                />
              </form>
            </div>
            <StorePill
              :model-value="it.storeId"
              :stores="store.stores"
              @update:model-value="id => store.setStoreForName(it.name, id)"
            />
          </li>
        </ul>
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
            :class="{ on: !editing && onList.has(s.key), editing, 'has-store': editing || onList.has(s.key), 'note-open': noteFor === s.key }"
          >
            <button
              v-if="!editing"
              class="chip-name"
              type="button"
              @click="onChipTap(s, $event)"
              :aria-expanded="noteFor === s.key"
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

            <!-- The note, once there is one (tapping it opens the note box too) -->
            <button
              v-if="!editing && onList.has(s.key) && store.getNote(s.name)"
              class="chip-note has-note"
              type="button"
              @click="onChipTap(s, $event)"
              :aria-label="`Note for ${s.name}: ${store.getNote(s.name)}`"
            >📝<span class="chip-note-text">{{ store.getNote(s.name) }}</span></button>

            <button
              v-if="editing"
              class="chip-remove"
              type="button"
              @click="store.removeStaple(s.id)"
              :aria-label="`Remove ${s.name}`"
              title="Remove from this list"
            >✕</button>

            <!-- Note box: opens right under the item you tapped -->
            <form
              v-if="!editing && noteFor === s.key"
              class="chip-pop"
              :style="{ left: `${popLeft}px`, width: `${popWidth}px`, '--arrow-left': `${arrowLeft}px` }"
              @submit.prevent="closeChipNote"
              @mousedown="keepFocus"
            >
              <div class="chip-pop-head">
                <span>📝 Note for <strong>{{ s.name }}</strong></span>
                <span v-if="!store.isNeeded(s.name)" class="chip-pop-from">on the list from a meal</span>
              </div>
              <input
                ref="chipNoteInput"
                class="form-input"
                v-model="chipNoteDraft"
                placeholder="Optional — e.g. 12, 2 kg, ripe ones"
                enterkeyhint="done"
                autocomplete="off"
                :aria-label="`Note for ${s.name}`"
                @keydown.esc.prevent="closeChipNote"
                @blur="onChipNoteBlur"
              />
              <div class="chip-pop-actions">
                <button
                  v-if="store.isNeeded(s.name)"
                  type="button"
                  class="chip-pop-remove"
                  @click="removeChip(s)"
                >✕ Take off list</button>
                <button type="submit" class="btn btn-primary btn-xs">Done</button>
              </div>
            </form>
          </div>
        </div>
        <!-- iPhones only raise the keyboard if focus happens during the tap itself:
             focus this hidden box straight away, then hand focus to the note box -->
        <input v-if="si === 0" ref="focusBridge" class="focus-bridge" tabindex="-1" aria-hidden="true" />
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
import { ref, computed, nextTick, watch, onMounted, onBeforeUnmount } from 'vue'
import { useMealStore } from '../stores/mealStore.js'
import { loadStoredCredentials } from '../lib/supabase.js'
import RESTOCK_SQL from '../lib/schema_restock.sql?raw'
import StorePill from './StorePill.vue'
import QuickAdd from './QuickAdd.vue'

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

// ── Running low: tap an item → it goes on the list and its note box opens beside it ──
const noteFor = ref(null)          // key of the item whose note box is open
const chipNoteDraft = ref('')
const chipNoteInput = ref(null)
const focusBridge = ref(null)
const popLeft = ref(0)
const popWidth = ref(280)
const arrowLeft = ref(22)
let _lastClosed = { key: null, at: 0 }

const _el = (r) => (Array.isArray(r.value) ? r.value[0] : r.value)

/** Keep the note box under the item but inside the card. */
function placePopover(chipEl) {
  const box = chipEl.closest('.chips') || chipEl.parentElement
  const c = chipEl.getBoundingClientRect()
  const b = box.getBoundingClientRect()
  const w = Math.min(290, b.width)
  const rel = c.left - b.left
  const left = Math.max(0, Math.min(rel, b.width - w))
  popWidth.value = w
  popLeft.value = left - rel
  // point the little arrow at the item, even when the box had to shift to fit
  arrowLeft.value = Math.max(12, Math.min(rel - left + Math.min(22, c.width / 2 - 5), w - 24))
}

// While a note box is open, keep it lined up with its item if the layout shifts
let _openChip = null
let _layoutWatch = null
function watchLayout(chipEl) {
  stopLayoutWatch()
  _openChip = chipEl
  if (typeof ResizeObserver === 'undefined') return
  _layoutWatch = new ResizeObserver(() => { if (_openChip?.isConnected) placePopover(_openChip) })
  _layoutWatch.observe(chipEl, { box: 'border-box' })
  _layoutWatch.observe(chipEl.closest('.chips') || chipEl.parentElement)
}

/** For the first half-second, re-check every frame (fonts, store tag, wrapping settling). */
function settlePopover(chipEl) {
  const until = performance.now() + 500
  const step = () => {
    if (_openChip !== chipEl || !chipEl.isConnected) return
    placePopover(chipEl)
    if (performance.now() < until) requestAnimationFrame(step)
  }
  requestAnimationFrame(step)
}
function stopLayoutWatch() {
  _layoutWatch?.disconnect()
  _layoutWatch = null
  _openChip = null
}
watch(noteFor, (key) => { if (!key) stopLayoutWatch() })
onBeforeUnmount(stopLayoutWatch)

async function onChipTap(s, e) {
  // Tapping the item whose box just closed (by this same tap) only closes it
  if (_lastClosed.key === s.key && Date.now() - _lastClosed.at < 400) return
  const chipEl = e.currentTarget.closest('.chip')
  _el(focusBridge)?.focus({ preventScroll: true })   // must happen during the tap (iPhone keyboard)
  if (!onList.value.has(s.key)) store.toggleNeeded(s.name)
  noteFor.value = s.key
  chipNoteDraft.value = store.getNote(s.name)
  // Measure only AFTER the page has updated: selecting adds the store tag, the
  // item gets wider and can jump to the next row. Measuring before that put the
  // box where the item used to be.
  await nextTick()
  placePopover(chipEl)
  watchLayout(chipEl)
  settlePopover(chipEl)
  _el(chipNoteInput)?.focus()
}

function closeChipNote() {
  const item = store.staples.find(x => x.key === noteFor.value)
  if (item && (chipNoteDraft.value || '').trim() !== store.getNote(item.name)) store.setNote(item.name, chipNoteDraft.value)
  _lastClosed = { key: noteFor.value, at: Date.now() }
  noteFor.value = null
}

function onChipNoteBlur() {
  if (noteFor.value) closeChipNote()
}

/** Taps inside the box (but not in the text field) shouldn't close it. */
function keepFocus(e) {
  if (e.target.tagName !== 'INPUT') e.preventDefault()
}

function removeChip(s) {
  noteFor.value = null
  _lastClosed = { key: s.key, at: Date.now() }
  store.toggleNeeded(s.name)
  // Taken off the list → its note goes too (unless a meal still needs it)
  if (!store.shoppingKeys.has(s.key) && store.getNote(s.name)) store.setNote(s.name, '')
}

function addStaple() {
  const s = store.addStaple(stapleName.value, stapleSection.value)
  if (s) stapleName.value = ''
}

async function startNote(it) {
  if (editingKey.value === it.key) return
  editingKey.value = it.key
  noteDraft.value = it.note || ''
  await nextTick()
  const el = Array.isArray(noteInput.value) ? noteInput.value[0] : noteInput.value
  el?.focus()
}

function saveNote(it) {
  if (editingKey.value !== it.key) return
  store.setNote(it.name, noteDraft.value)
  editingKey.value = null
}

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

.btn-whatsapp {
  background: #25d366;
  color: #fff;
  border: none;
  white-space: nowrap;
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
.store-group + .store-group { margin-top: 16px; }
.store-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 2px;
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
.item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 2px;
  border-bottom: 1px solid rgba(237,224,204,0.6);
}
.item:last-child { border-bottom: none; }

.bought-btn {
  width: 28px; height: 28px;
  border-radius: 50%;
  border: 2px solid var(--parchment-dark);
  background: #fff;
  flex-shrink: 0;
  cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  transition: all 0.15s;
}
.bought-tick { color: transparent; font-size: 14px; font-weight: 700; }
.bought-btn:hover, .bought-btn:active { border-color: var(--sage); background: var(--sage-bg); }
.bought-btn:hover .bought-tick, .bought-btn:active .bought-tick { color: var(--sage); }

.item-main { flex: 1; min-width: 0; cursor: text; }
.item-name { font-size: 15px; font-weight: 500; color: var(--charcoal); }
.item-meta { display: flex; flex-wrap: wrap; gap: 2px 10px; margin-top: 2px; }
.item-note { font-size: 12px; color: var(--terracotta); }
.item-from { font-size: 12px; color: var(--brown-lt); }
.note-edit { margin-top: 6px; }
.note-edit .form-input { padding: 6px 10px; font-size: 13px; }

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

/* Note on a Running low button */
.chip { position: relative; }
.chip.note-open { z-index: 30; }
.chip-note {
  display: inline-flex; align-items: center; gap: 3px;
  max-width: 120px;
  background: #fff6e8; border: 1px solid var(--terracotta); border-radius: 12px;
  padding: 2px 7px; margin-left: 3px; min-height: 22px;
  font-size: 11px; color: var(--terracotta); cursor: pointer; font-family: var(--font-body);
}
.chip-note-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* The note box that opens under a tapped item */
.chip-pop {
  position: absolute;
  top: calc(100% + 6px);
  z-index: 40;
  background: #fff;
  border: 1px solid var(--parchment-dark);
  border-radius: 12px;
  box-shadow: 0 10px 28px rgba(44, 36, 22, 0.18);
  padding: 10px;
  cursor: default;
}
.chip-pop::before {           /* little pointer up to the item */
  content: '';
  position: absolute; top: -6px; left: var(--arrow-left, 22px);
  width: 10px; height: 10px; background: #fff;
  border-left: 1px solid var(--parchment-dark); border-top: 1px solid var(--parchment-dark);
  transform: rotate(45deg);
}
.chip-pop-head {
  display: flex; justify-content: space-between; align-items: baseline; gap: 8px;
  font-size: 12.5px; color: var(--brown-mid); margin-bottom: 7px;
}
.chip-pop-from { font-size: 11px; color: var(--sage); white-space: nowrap; }
.chip-pop .form-input { padding: 8px 12px; }
.chip-pop-actions { display: flex; align-items: center; justify-content: space-between; margin-top: 8px; gap: 8px; }
.chip-pop-actions .btn { margin-left: auto; }
.chip-pop-remove {
  background: none; border: none; padding: 4px 2px; cursor: pointer;
  font-size: 12.5px; color: var(--terracotta); font-family: var(--font-body);
}
.focus-bridge {
  position: fixed; top: 0; left: 0; width: 1px; height: 1px;
  opacity: 0; pointer-events: none; font-size: 16px; border: 0; padding: 0;
}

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
