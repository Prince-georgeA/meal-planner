<template>
  <!-- Its own component, so typing only redraws this box — not the whole list page -->
  <form class="quick-add" @submit.prevent="submit" autocomplete="off">
    <div class="qa-field">
      <input
        ref="inputRef"
        class="form-input"
        :value="query"
        @input="onInput"
        @focus="open = true"
        @blur="onBlur"
        @keydown.down.prevent="move(1)"
        @keydown.up.prevent="move(-1)"
        @keydown.esc="open = false"
        placeholder="Add an item… (e.g. Milk)"
        enterkeyhint="done"
        autocomplete="off"
        autocorrect="off"
        autocapitalize="sentences"
        spellcheck="false"
        role="combobox"
        aria-autocomplete="list"
        :aria-expanded="showList"
      />
      <ul v-if="showList" class="qa-list" role="listbox">
        <li
          v-for="(m, i) in matches"
          :key="m.key"
          class="qa-option"
          :class="{ active: i === active, on: onList.has(m.key) }"
          role="option"
          :aria-selected="i === active"
          @mousedown.prevent="pick(m)"
        >
          <span class="qa-name">
            <template v-if="m.hit >= 0">{{ m.name.slice(0, m.hit) }}<strong>{{ m.name.slice(m.hit, m.hit + q.length) }}</strong>{{ m.name.slice(m.hit + q.length) }}</template>
            <template v-else>{{ m.name }}</template>
          </span>
          <span v-if="onList.has(m.key)" class="qa-tag on">✓ on list</span>
          <span v-else-if="storeOf(m.key)" class="qa-tag">{{ storeOf(m.key).emoji }} {{ storeOf(m.key).name }}</span>
        </li>
      </ul>
    </div>
    <button class="btn btn-primary" type="submit" :disabled="!query.trim()">Add</button>
  </form>
</template>

<script setup>
import { ref, computed } from 'vue'
import { useMealStore, cleanIngName, normIng } from '../stores/mealStore.js'

const store = useMealStore()

const query = ref('')
const open = ref(false)
const active = ref(-1)
const inputRef = ref(null)

// Built once per change to staples/recipes, not per keystroke
const index = computed(() => {
  const map = new Map()
  for (const s of store.staples) map.set(s.key, { key: s.key, name: s.name, lower: s.name.toLowerCase() })
  for (const r of store.recipes) {
    for (const ing of r.ingredients || []) {
      const key = normIng(ing)
      if (key && !map.has(key)) {
        const name = cleanIngName(ing)
        map.set(key, { key, name, lower: name.toLowerCase() })
      }
    }
  }
  return [...map.values()]
})

const q = computed(() => query.value.trim().toLowerCase())

// Best 6: starts with > a word starts with > contains anywhere
const matches = computed(() => {
  const term = q.value
  if (!term) return []
  const scored = []
  for (const it of index.value) {
    const hit = it.lower.indexOf(term)
    if (hit < 0) continue
    const rank = hit === 0 ? 0 : it.lower[hit - 1] === ' ' || it.lower[hit - 1] === '/' ? 1 : 2
    scored.push({ ...it, hit, rank })
  }
  scored.sort((a, b) => a.rank - b.rank || a.name.length - b.name.length || a.name.localeCompare(b.name))
  return scored.slice(0, 6)
})

const showList = computed(() => open.value && matches.value.length > 0)
const onList = computed(() => store.shoppingKeys)

function storeOf(key) {
  const id = store.storeForName(key)
  return id ? store.stores.find(s => s.id === id) : null
}

function onInput(e) {
  query.value = e.target.value
  active.value = -1
  open.value = true
}

function move(step) {
  if (!matches.value.length) return
  open.value = true
  const n = matches.value.length
  active.value = (active.value + step + n) % n
}

function pick(m) {
  if (store.addToList(m.name)) clear()
}

function submit() {
  if (showList.value && active.value >= 0) return pick(matches.value[active.value])
  // Use the tidy name if what was typed matches a known item exactly
  const exact = index.value.find(it => it.key === normIng(query.value))
  if (store.addToList(exact ? exact.name : query.value)) clear()
}

function clear() {
  query.value = ''
  active.value = -1
  open.value = false
  inputRef.value?.focus()
}

function onBlur() {
  setTimeout(() => { open.value = false }, 120)
}
</script>

<style scoped>
.quick-add { display: flex; gap: 8px; margin-bottom: 14px; }
.qa-field { position: relative; flex: 1; min-width: 0; }
.qa-field .form-input { width: 100%; }

.qa-list {
  position: absolute;
  left: 0; right: 0; top: calc(100% + 4px);
  z-index: 50;
  list-style: none;
  background: #fff;
  border: 1px solid var(--parchment-dark);
  border-radius: var(--radius-md, 10px);
  box-shadow: 0 8px 24px rgba(44, 36, 22, 0.14);
  overflow: hidden;
}
.qa-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 11px 14px;            /* comfortable tap target */
  font-size: 15px;
  color: var(--charcoal);
  cursor: pointer;
  border-bottom: 1px solid rgba(237, 224, 204, 0.6);
}
.qa-option:last-child { border-bottom: none; }
.qa-option.active, .qa-option:hover { background: var(--cream); }
.qa-option.on { color: var(--brown-lt); }
.qa-name strong { font-weight: 700; color: var(--terracotta); }
.qa-option.on .qa-name strong { color: inherit; }
.qa-tag { font-size: 11.5px; color: var(--brown-lt); white-space: nowrap; flex-shrink: 0; }
.qa-tag.on { color: var(--sage); font-weight: 600; }
</style>
