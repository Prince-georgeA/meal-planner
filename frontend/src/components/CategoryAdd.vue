<template>
  <!-- ＋ beside an item that isn't in Running low yet: pick a category and it's added there -->
  <div class="cat-add-wrapper" ref="wrapperRef">
    <button
      class="cat-add-btn"
      type="button"
      @click.stop="toggleOpen"
      :aria-label="`Add ${itemName} to Running low`"
      :title="`Add ${itemName} to Running low`"
    >＋</button>

    <Teleport to="body">
      <Transition name="pop">
        <div
          v-if="open"
          class="store-popover-fixed cat-popover"
          :style="popoverStyle"
          @click.stop
          ref="popoverRef"
        >
          <p class="popover-label">Add to Running low</p>
          <div
            v-for="sec in sections"
            :key="sec"
            class="popover-option"
            @click="pick(sec)"
          >{{ sec }}</div>
          <form class="cat-new" @submit.prevent="pickNew">
            <input
              v-model="newName"
              class="cat-new-input"
              placeholder="New category…"
              enterkeyhint="done"
              autocomplete="off"
              aria-label="New category name"
            />
            <button type="submit" class="cat-new-btn" :disabled="!newName.trim()">Add</button>
          </form>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'

const props = defineProps({
  itemName: { type: String, required: true },
  sections: { type: Array, required: true },   // existing Running low categories, in order
})
const emit = defineEmits(['pick'])

const open = ref(false)
const newName = ref('')
const wrapperRef = ref(null)
const popoverRef = ref(null)
const pos = ref({ top: 0, right: 0, openUp: false })

const popoverHeight = computed(() => 34 + 32 * props.sections.length + 52)

const popoverStyle = computed(() => {
  const { top, right, openUp } = pos.value
  return {
    position: 'fixed',
    right: `${right}px`,
    top: openUp ? 'auto' : `${top}px`,
    bottom: openUp ? `${window.innerHeight - top + 8}px` : 'auto',
    maxHeight: '60vh',
    overflowY: 'auto',
    zIndex: 9999,
  }
})

function calcPosition() {
  if (!wrapperRef.value) return
  const r = wrapperRef.value.getBoundingClientRect()
  pos.value = {
    top: r.bottom + 5,
    right: Math.max(4, window.innerWidth - r.right),
    openUp: window.innerHeight - r.bottom < Math.min(popoverHeight.value, window.innerHeight * 0.6) + 12,
  }
}

function toggleOpen() {
  if (open.value) { open.value = false; return }
  newName.value = ''
  calcPosition()
  open.value = true
}

function pick(sec) {
  emit('pick', sec)
  open.value = false
}

function pickNew() {
  const typed = newName.value.trim()
  if (!typed) return
  // Same name as an existing category (any capitals) → use that one
  const existing = props.sections.find(s => s.toLowerCase() === typed.toLowerCase())
  pick(existing || typed)
}

function onOutside(e) {
  const w = wrapperRef.value, p = popoverRef.value
  if (open.value && w && !w.contains(e.target) && p && !p.contains(e.target)) open.value = false
}
function onScrollOrResize() { if (open.value) calcPosition() }

onMounted(() => {
  document.addEventListener('mousedown', onOutside)
  window.addEventListener('scroll', onScrollOrResize, true)
  window.addEventListener('resize', onScrollOrResize)
})
onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onOutside)
  window.removeEventListener('scroll', onScrollOrResize, true)
  window.removeEventListener('resize', onScrollOrResize)
})
</script>

<style scoped>
.cat-add-wrapper { position: relative; display: inline-flex; flex-shrink: 0; }
.cat-add-btn {
  width: 24px; height: 24px;
  border-radius: 50%;
  border: 1.5px dashed var(--sage, #6b8f71);
  background: #fff;
  color: var(--sage, #6b8f71);
  font-size: 14px; font-weight: 700; line-height: 1;
  display: inline-flex; align-items: center; justify-content: center;
  cursor: pointer;
  position: relative;
}
.cat-add-btn::before { content: ''; position: absolute; inset: -8px; }   /* easier to tap */
</style>

<style>
.cat-popover .popover-option { font-size: 13px; }
.cat-popover .cat-new {
  display: flex; gap: 6px; align-items: center;
  margin-top: 4px; padding-top: 6px;
  border-top: 1px solid var(--parchment, #ede0cc);
}
.cat-popover .cat-new-input {
  flex: 1; min-width: 0;
  padding: 6px 9px;
  border: 1px solid var(--parchment-dark, #d9c9ae);
  border-radius: 8px;
  font-family: var(--font-body, 'DM Sans', sans-serif);
  font-size: 13px;
  background: #fff;
}
.cat-popover .cat-new-btn {
  border: none; border-radius: 8px;
  background: var(--sage, #6b8f71); color: #fff;
  padding: 6px 10px; font-size: 12.5px; font-weight: 600; cursor: pointer;
  font-family: var(--font-body, 'DM Sans', sans-serif);
}
.cat-popover .cat-new-btn:disabled { opacity: 0.45; cursor: default; }
</style>
