/**
 * MealPlanner — Pinia Store (Supabase + full features)
 * =====================================================
 * All data lives in the user's own Supabase project.
 * Features: weeks, calendar view, store tagging, ingredient comments,
 *           calendar↔week sync, WhatsApp shopping list.
 */

import { defineStore } from 'pinia'
import { ref, computed, watch } from 'vue'
import { getClient } from '../lib/supabase.js'

// ── Constants ─────────────────────────────────────────────────────────────
const DATA_VERSION       = 3                          // 3 = restock list (Dec 2026)
const BOUGHT_LOG_KEEP_MS = 7 * 24 * 60 * 60 * 1000   // keep "recently bought" for a week
const RECENT_BOUGHT_MS   = 24 * 60 * 60 * 1000       // show it (with undo) for a day
const REFRESH_MIN_MS     = 4 * 1000                  // reload when the app is reopened, at most every 4s

// Ingredients most kitchens always have — sink to the bottom of a meal's ingredients
// and skipped by "tick all". Changeable in the app with the 🏠 button.
const DEFAULT_BASICS = [
  'Salt', 'Water', 'Oil', 'Sugar', 'Black pepper', 'Pepper', 'Oil or ghee', 'Ghee or oil',
  'Turmeric powder', 'Red chilli powder', 'Coriander powder', 'Cumin seeds', 'Cumin powder',
  'Mustard seeds', 'Garam masala', 'Asafoetida',
]

// ── Ingredient name helpers ───────────────────────────────────────────────
// "300g pasta (penne/rigatoni)" → "Pasta",  "4 tomatoes" → "Tomatoes"
const QTY_RE = /^\s*\d+([.,/]\d+)?\s*(kg|g|ml|l|tbsp|tsp|cups?|cloves?|pcs?|x)?\b\.?\s*/i

export function cleanIngName(raw) {
  const original = String(raw || '').replace(/\s+/g, ' ').trim()
  let s = original.replace(/\(.*?\)/g, ' ').replace(/\s+/g, ' ').trim()
  s = s.replace(QTY_RE, '').trim()
  if (!s) s = original
  return s.charAt(0).toUpperCase() + s.slice(1)
}

function _singular(w) {
  if (w.length <= 3) return w
  if (w.endsWith('oes')) return w.slice(0, -2)
  if (w.endsWith('ies')) return w.slice(0, -3) + 'y'
  if (w.endsWith('ss') || w.endsWith('us')) return w
  if (w.endsWith('s')) return w.slice(0, -1)
  return w
}

/** Matching key, so "4 tomatoes", "Tomato" and "Tomatoes " are the same item. */
export function normIng(raw) {
  return cleanIngName(raw).toLowerCase().replace(/[’`]/g, "'").split(' ').map(_singular).join(' ')
}

const newId = (prefix) => `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`

/** True when a Supabase error means "that table doesn't exist yet". */
function isMissingTable(err) {
  if (!err) return false
  return ['42P01', 'PGRST205', 'PGRST204'].includes(err.code) ||
    /does not exist|schema cache/i.test(err.message || '')
}

export const CAT_META = {
  breakfast: { emoji: '☀️',  label: 'Breakfast',     colorClass: 'cat-breakfast', pillClass: 'pill-breakfast' },
  lunch:     { emoji: '🌿', label: 'Lunch',          colorClass: 'cat-lunch',     pillClass: 'pill-lunch'     },
  dinner:    { emoji: '🌙', label: 'Dinner',         colorClass: 'cat-dinner',    pillClass: 'pill-dinner'    },
  snacks:    { emoji: '🍎', label: 'Snacks/Fruits',  colorClass: 'cat-snacks',    pillClass: 'pill-snacks'    },
}
export const CATEGORIES = Object.keys(CAT_META)

export const SEED_STORES = [
  { id: 's1', name: 'Market',  emoji: '🏪', color: '#6b8f71', position: 0 },
  { id: 's2', name: 'Woolies', emoji: '🛒', color: '#007837', position: 1 },
  { id: 's3', name: 'Coles',   emoji: '🔴', color: '#d62b2b', position: 2 },
  { id: 's4', name: 'Other',   emoji: '🛍️', color: '#a07850', position: 3 },
]

// ── Supabase helpers ──────────────────────────────────────────────────────
function db() {
  const client = getClient()
  if (!client) throw new Error('Supabase not connected')
  return client
}

async function sbInsert(table, data) {
  const { data: row, error } = await db().from(table).insert(data).select().single()
  if (error) throw error
  return row
}
async function sbUpsert(table, data) {
  const { error } = await db().from(table).upsert(data)
  if (error) throw error
}
async function sbUpdate(table, id, data) {
  const { error } = await db().from(table).update(data).eq('id', id)
  if (error) throw error
}
async function sbDelete(table, id) {
  const { error } = await db().from(table).delete().eq('id', id)
  if (error) throw error
}

// ── Store ─────────────────────────────────────────────────────────────────
export const useMealStore = defineStore('meal', () => {

  // ── State ─────────────────────────────────────────────────────────────
  const recipes            = ref([])
  const weeks              = ref([])
  const stores             = ref([])
  const recipeStores       = ref({})   // { [recipeId]: { [ingIdx]: storeId } }
  const weekOverrides      = ref({})   // { [weekId:foodId:ingIdx]: storeId }
  const checkedIngredients = ref({})   // { 'weekId:foodId:ingIdx': true }
  const ingredientComments = ref({})   // { 'weekId:foodId:ingIdx': { text, createdAt } }
  const lastActivityAt     = ref({})   // { [weekId]: timestamp }
  const calendarMeals      = ref({})   // { 'YYYY-MM-DD': { breakfast:[…], … } }
  const toast              = ref(null)
  const syncStatus         = ref('idle')

  // ── Restock / shopping list (data version 3) ──
  const staples        = ref([])     // [{ id(=key), key, name, section, position }]
  const needed         = ref({})     // { key: { name, addedAt } }  — list_items table
  const itemSettings   = ref({})     // { key: { store_id, basic, note } }
  const boughtLog      = ref([])     // [{ id, key, name, boughtAt, refs, note }]
  const restockReady   = ref(true)   // false until the one-time SQL update has been run
  const loaded         = ref(false)

  let _toastTimer = null
  let _pendingWrites = 0
  let _lastLoadAt = 0

  // ── Toast ──────────────────────────────────────────────────────────────
  function showToast(message, type = 'success') {
    if (_toastTimer) clearTimeout(_toastTimer)
    toast.value = { message, type }
    _toastTimer = setTimeout(() => { toast.value = null }, 2800)
  }

  // ── Sync helpers ───────────────────────────────────────────────────────
  function setSaving() { syncStatus.value = 'saving' }
  function setSaved()  {
    syncStatus.value = 'saved'
    setTimeout(() => { if (syncStatus.value === 'saved') syncStatus.value = 'idle' }, 2000)
  }
  function setOffline() { syncStatus.value = 'offline' }

  async function withSync(fn) {
    setSaving()
    _pendingWrites++
    try {
      const result = await fn()
      setSaved()
      announceChange()
      return result
    } catch (err) {
      console.error('Supabase error:', err)
      setOffline()
      showToast('Sync failed — check connection', 'error')
      throw err
    } finally {
      _pendingWrites--
      if (_pendingWrites === 0 && _refreshAfterWrites) {
        _refreshAfterWrites = false
        scheduleRemoteRefresh()
      }
    }
  }

  /** Throw on a Supabase { error } result (for use inside withSync). */
  async function sb(query) {
    const { data, error } = await query
    if (error) throw error
    return data
  }

  // ── Init: load all data from Supabase ──────────────────────────────────
  async function initFromServer({ quiet = false } = {}) {
    const client = getClient()
    if (!client) { syncStatus.value = 'offline'; stopLiveSync(); return }
    if (!quiet) syncStatus.value = 'saving'
    _lastLoadAt = Date.now()
    try {
      const [
        { data: recipesData,   error: e1 },
        { data: weeksData,     error: e2 },
        { data: foodsData,     error: e3 },
        { data: storesData,    error: e4 },
        { data: ingStores,     error: e5 },
        { data: checkedData,   error: e6 },
        { data: commentsData,  error: e7 },
        { data: calData,       error: e8 },
      ] = await Promise.all([
        client.from('recipes').select('*').order('id'),
        client.from('weeks').select('*').order('id'),
        client.from('week_foods').select('*').order('position').order('id'),
        client.from('stores').select('*').order('position'),
        client.from('ingredient_stores').select('*'),
        client.from('checked_ingredients').select('*'),
        client.from('ingredient_comments').select('*'),
        client.from('calendar_meals').select('*'),
      ])

      if (e1 || e2 || e3) { syncStatus.value = 'offline'; return }

      // Recipes
      recipes.value = (recipesData || []).map(r => ({ ...r, ingredients: r.ingredients || [] }))

      // Weeks + foods
      const blankCats = () => ({ breakfast: [], lunch: [], dinner: [], snacks: [] })
      const foodsByWeek = {}
      for (const f of (foodsData || [])) {
        if (!foodsByWeek[f.week_id]) foodsByWeek[f.week_id] = blankCats()
        foodsByWeek[f.week_id][f.category].push({
          id: f.id, name: f.name, emoji: f.emoji,
          recipeId: f.recipe_id,
          customIngredients: f.custom_ingredients || [],
          syncedFromCalendar: f.synced_from_calendar || false,
        })
      }
      weeks.value = (weeksData || []).map(w => ({
        id: w.id, label: w.label, dates: w.dates || '',
        dateFrom: w.date_from || null,
        dateTo:   w.date_to   || null,
        createdAt: new Date(w.created_at).getTime(),
        categories: foodsByWeek[w.id] || blankCats(),
      }))

      // Stores (seed if empty)
      if (!storesData?.length) {
        await client.from('stores').insert(SEED_STORES)
        stores.value = [...SEED_STORES]
      } else {
        stores.value = storesData
      }

      // recipeStores map
      const rsMap = {}
      for (const { recipe_id, ing_index, store_id } of (ingStores || [])) {
        if (!rsMap[recipe_id]) rsMap[recipe_id] = {}
        rsMap[recipe_id][ing_index] = store_id
      }
      recipeStores.value = rsMap

      // checkedIngredients
      const checked = {}
      for (const { week_id, food_id, ing_index } of (checkedData || [])) {
        checked[`${week_id}:${food_id}:${ing_index}`] = true
      }
      checkedIngredients.value = checked

      // ingredientComments
      const comments = {}
      for (const { week_id, food_id, ing_index, text, created_at } of (commentsData || [])) {
        comments[`${week_id}:${food_id}:${ing_index}`] = { text, createdAt: new Date(created_at).getTime() }
      }
      ingredientComments.value = comments

      // calendarMeals
      const calMap = {}
      for (const row of (calData || [])) {
        if (!calMap[row.date_str]) calMap[row.date_str] = { breakfast: [], lunch: [], dinner: [], snacks: [] }
        calMap[row.date_str][row.category].push({
          recipeId: row.recipe_id,
          name:     row.name,
          emoji:    row.emoji,
        })
      }
      calendarMeals.value = calMap

      await loadRestock(client)
      if (restockReady.value) {
        await migrateToRestock(client)
        await loadResetMeta(client)
        await checkAutoReset(client)
      }

      loaded.value = true
      startLiveSync()
      if (!quiet || syncStatus.value === 'offline') syncStatus.value = 'idle'
    } catch (err) {
      console.error('initFromServer failed:', err)
      syncStatus.value = 'offline'
    }
  }

  // ── Live sync between phones ─────────────────────────────────────────────
  // After every save, this phone sends a tiny "something changed" message over
  // Supabase Realtime (Broadcast). Other phones with the app open hear it and
  // reload within a second or so. No database setup is needed for this.
  // Backups, in case the live connection isn't available:
  //   • reload when the app comes back on screen (switching apps, unlocking, back online)
  //   • while not live, check every 15 seconds when the app is on screen
  //   • the ↻ button on the Shopping list
  const LIVE_TOPIC = 'mealplanner-sync'
  const POLL_MS = 15 * 1000
  const liveStatus = ref('off')            // 'live' | 'connecting' | 'polling' | 'off'
  const refreshing = ref(false)
  const lastRefreshAt = ref(0)
  const deviceId = newId('d')
  let _channel = null
  let _announceTimer = null
  let _remoteTimer = null
  let _pollTimer = null
  let _refreshAfterWrites = false
  let _loading = null

  /** Reload everything from Supabase — once at a time, and never over this phone's unsaved changes. */
  async function refreshNow() {
    if (!getClient() || !loaded.value) return
    if (_pendingWrites > 0) { _refreshAfterWrites = true; return }
    if (_loading) { _refreshAfterWrites = true; return _loading }
    refreshing.value = true
    _loading = initFromServer({ quiet: true }).finally(() => {
      _loading = null
      refreshing.value = false
      lastRefreshAt.value = Date.now()
      if (_refreshAfterWrites && _pendingWrites === 0) { _refreshAfterWrites = false; scheduleRemoteRefresh() }
    })
    return _loading
  }

  /** The ↻ button. */
  async function manualRefresh() {
    await refreshNow()
    if (_loading) await _loading
  }

  function scheduleRemoteRefresh() {
    clearTimeout(_remoteTimer)
    _remoteTimer = setTimeout(refreshNow, 400)   // several quick changes → one reload
  }

  /** Tell other phones something changed (bundled: many saves → one message). */
  function announceChange() {
    if (!_channel) return
    clearTimeout(_announceTimer)
    _announceTimer = setTimeout(() => {
      _channel?.send({ type: 'broadcast', event: 'changed', payload: { by: deviceId, at: Date.now() } })
        .catch(() => {})
    }, 300)
  }

  function startLiveSync() {
    const client = getClient()
    if (!client || _channel) return
    liveStatus.value = 'connecting'
    _channel = client.channel(LIVE_TOPIC, { config: { broadcast: { self: false } } })
    _channel
      .on('broadcast', { event: 'changed' }, (msg) => {
        if (msg?.payload?.by !== deviceId) scheduleRemoteRefresh()
      })
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          const wasDown = liveStatus.value === 'polling'
          liveStatus.value = 'live'
          stopPolling()
          if (wasDown) scheduleRemoteRefresh()     // catch up on anything missed while offline
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          if (_channel) { liveStatus.value = 'polling'; startPolling() }
        }
      })
    startPolling()   // until the live connection is confirmed
  }

  function stopLiveSync() {
    stopPolling()
    if (_channel) { const ch = _channel; _channel = null; getClient()?.removeChannel(ch).catch(() => {}) }
    liveStatus.value = 'off'
  }

  function startPolling() {
    if (_pollTimer) return
    _pollTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
      if (liveStatus.value !== 'live') refreshNow()
    }, POLL_MS)
  }

  function stopPolling() {
    clearInterval(_pollTimer)
    _pollTimer = null
  }

  /** Reload when the app comes back on screen (at most every few seconds). */
  function refreshIfStale() {
    if (Date.now() - _lastLoadAt < REFRESH_MIN_MS) return
    refreshNow()
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') refreshIfStale()
    })
    window.addEventListener('focus', refreshIfStale)
    window.addEventListener('pageshow', refreshIfStale)     // returning to a page Safari kept in memory
    window.addEventListener('online', refreshIfStale)
  }

  async function loadRestock(client) {
    const [
      { data: stData,   error: s1 },
      { data: liData,   error: s2 },
      { data: setData,  error: s3 },
      { data: blData,   error: s4 },
    ] = await Promise.all([
      client.from('staples').select('*').order('position').order('name'),
      client.from('list_items').select('*'),
      client.from('item_settings').select('*'),
      client.from('bought_log').select('*').order('bought_at', { ascending: false }).limit(100),
    ])
    const err = s1 || s2 || s3 || s4
    if (err) {
      if (isMissingTable(err)) { restockReady.value = false; return }
      throw err
    }
    restockReady.value = true
    staples.value = (stData || []).map(r => ({ id: r.key, key: r.key, name: r.name, section: r.section, position: r.position }))
    needed.value = Object.fromEntries((liData || []).map(r => [r.key, { name: r.name, addedAt: Number(r.added_at) }]))
    itemSettings.value = Object.fromEntries((setData || []).map(r => [r.key, { store_id: r.store_id, basic: !!r.basic, note: r.note }]))
    boughtLog.value = (blData || []).map(r => ({
      id: r.id, key: r.key, name: r.name, boughtAt: Number(r.bought_at), refs: r.refs || [], note: r.note,
    }))

    // Forget bought history older than a week
    const cutoff = Date.now() - BOUGHT_LOG_KEEP_MS
    if (boughtLog.value.some(b => b.boughtAt < cutoff)) {
      boughtLog.value = boughtLog.value.filter(b => b.boughtAt >= cutoff)
      client.from('bought_log').delete().lt('bought_at', cutoff).then(() => {})
    }
  }

  /**
   * One-time conversion of older data to the restock-list model.
   * Runs once per database (tracked in app_meta.data_version). Before changing
   * anything it saves a full copy of the old data in app_meta.backup_before_restock.
   *  1. Store tags were saved per recipe by ingredient POSITION (broke when a
   *     recipe was edited). Copy them to tags by ingredient NAME.
   *  2. "Recipes" with no meal type (Vegetables, Dairy, Meat…) were really
   *     restock lists — turn them into staples, then remove them from meals.
   *  3. Old notes → notes by item name. 4. Seed "always at home" basics.
   */
  async function migrateToRestock(client) {
    const { data: meta, error } = await client.from('app_meta').select('*').in('key', ['data_version', 'backup_before_restock'])
    if (error) throw error
    const version = meta.find(m => m.key === 'data_version')?.value?.version || 2
    if (version >= DATA_VERSION) return
    const hasBackup = meta.some(m => m.key === 'backup_before_restock')

    // 0. Backup (only the first time)
    if (!hasBackup) {
      const tables = ['recipes', 'weeks', 'week_foods', 'stores', 'ingredient_stores',
                      'checked_ingredients', 'ingredient_comments', 'calendar_meals']
      const snapshot = { taken_at: new Date().toISOString() }
      for (const t of tables) {
        const { data, error: e } = await client.from(t).select('*')
        if (e) throw e
        snapshot[t] = data
      }
      const { error: eb } = await client.from('app_meta').upsert({ key: 'backup_before_restock', value: snapshot })
      if (eb) throw eb
    }

    // 1 + 3 + 4. Item settings (built on top of anything already there)
    const storeIds = new Set(stores.value.map(s => s.id))
    const settings = JSON.parse(JSON.stringify(itemSettings.value))
    const ensure = (k) => (settings[k] ||= { store_id: null, basic: false, note: null })
    for (const r of recipes.value) {
      const map = recipeStores.value[r.id] || {}
      ;(r.ingredients || []).forEach((ing, idx) => {
        const sid = map[idx]
        const k = normIng(ing)
        if (k && sid && storeIds.has(sid) && !settings[k]?.store_id) ensure(k).store_id = sid
      })
    }
    for (const [ck, c] of Object.entries(ingredientComments.value)) {
      const [wId, fId, idx] = ck.split(':').map(Number)
      const week = weeks.value.find(w => w.id === wId)
      const food = week && Object.values(week.categories).flat().find(f => f.id === fId)
      const ing = food && getFoodIngredients(food)[idx]
      if (ing && c?.text && !settings[normIng(ing)]?.note) ensure(normIng(ing)).note = c.text
    }
    if (!hasBackup) for (const b of DEFAULT_BASICS) ensure(normIng(b)).basic = true
    const settingRows = Object.entries(settings).map(([key, v]) => ({ key, store_id: v.store_id, basic: !!v.basic, note: v.note || null }))
    if (settingRows.length) {
      const { error: es } = await client.from('item_settings').upsert(settingRows)
      if (es) throw es
    }
    itemSettings.value = settings

    // 2. Pseudo-recipes → staples (save staples BEFORE removing anything)
    const pseudo = recipes.value.filter(r => !r.category)
    if (pseudo.length) {
      const rows = []
      for (const r of pseudo) {
        for (const ing of r.ingredients || []) {
          const key = normIng(ing)
          if (!key || rows.some(x => x.key === key) || staples.value.some(x => x.key === key)) continue
          rows.push({ key, name: cleanIngName(ing), section: r.name, position: staples.value.length + rows.length })
        }
      }
      if (rows.length) {
        const { error: e2 } = await client.from('staples').upsert(rows)
        if (e2) throw e2
        staples.value.push(...rows.map(r => ({ id: r.key, ...r })))
      }
      const ids = pseudo.map(r => r.id)
      const { error: e3 } = await client.from('week_foods').delete().in('recipe_id', ids)
      if (e3) throw e3
      const { error: e4 } = await client.from('recipes').delete().in('id', ids)
      if (e4) throw e4
      recipes.value = recipes.value.filter(r => !ids.includes(r.id))
      for (const w of weeks.value) {
        for (const cat of Object.keys(w.categories)) {
          const gone = w.categories[cat].filter(f => ids.includes(f.recipeId))
          w.categories[cat] = w.categories[cat].filter(f => !ids.includes(f.recipeId))
          for (const f of gone) {
            for (const k of Object.keys(checkedIngredients.value)) {
              if (k.startsWith(`${w.id}:${f.id}:`)) delete checkedIngredients.value[k]
            }
          }
        }
      }
      for (const [d, meals] of Object.entries(calendarMeals.value)) {
        for (const cat of Object.keys(meals)) meals[cat] = meals[cat].filter(m => !ids.includes(m.recipeId))
      }
    }

    const { error: ev } = await client.from('app_meta').upsert({ key: 'data_version', value: { version: DATA_VERSION } })
    if (ev) throw ev
    if (pseudo.length) showToast(`Moved ${pseudo.map(r => r.name).join(', ')} to the Running low list`, 'info')
  }

  // ── Recipe actions ─────────────────────────────────────────────────────
  async function addRecipe(payload) {
    const data = {
      name:        payload.name.trim(),
      emoji:       payload.emoji || '🍽️',
      category:    payload.category || null,
      ingredients: payload.ingredients.filter(i => i.trim()),
    }
    return await withSync(async () => {
      const row = await sbInsert('recipes', data)
      const recipe = { ...row, ingredients: row.ingredients || [] }
      recipes.value.push(recipe)
      showToast(`"${recipe.name}" added to recipe library`)
      return recipe
    })
  }

  async function updateRecipe(id, payload) {
    const idx = recipes.value.findIndex(r => r.id === id)
    if (idx === -1) return
    const updated = {
      name:        payload.name.trim(),
      emoji:       payload.emoji || recipes.value[idx].emoji,
      category:    payload.category || null,
      ingredients: payload.ingredients.filter(i => i.trim()),
    }
    recipes.value[idx] = { ...recipes.value[idx], ...updated }
    withSync(() => sbUpdate('recipes', id, updated))
    showToast('Recipe updated')
  }

  async function deleteRecipe(id) {
    const idx = recipes.value.findIndex(r => r.id === id)
    if (idx === -1) return
    recipes.value.splice(idx, 1)
    delete recipeStores.value[id]
    withSync(() => sbDelete('recipes', id))
    showToast('Recipe removed', 'info')
  }

  function getRecipeById(id) {
    return recipes.value.find(r => r.id === id) || null
  }

  const recipesByCategory = computed(() => {
    const grouped = { breakfast: [], lunch: [], dinner: [], snacks: [], uncategorised: [] }
    for (const r of recipes.value) {
      const key = (r.category && grouped[r.category] !== undefined) ? r.category : 'uncategorised'
      grouped[key].push(r)
    }
    return grouped
  })

  // ── Week actions ───────────────────────────────────────────────────────
  async function addWeek(label = null, dateFrom = null, dateTo = null) {
    const n = weeks.value.length + 1
    const wLabel = label || `Week ${n}`
    let fromTs = null, toTs = null
    if (dateFrom && dateTo) {
      const f = new Date(dateFrom); f.setHours(0,0,0,0)
      const t = new Date(dateTo);   t.setHours(0,0,0,0)
      fromTs = f.getTime(); toTs = t.getTime()
    }
    return await withSync(async () => {
      const row = await sbInsert('weeks', {
        label: wLabel, dates: '',
        date_from: fromTs, date_to: toTs,
      })
      const week = {
        id: row.id, label: row.label, dates: '',
        dateFrom: fromTs, dateTo: toTs,
        createdAt: new Date(row.created_at).getTime(),
        categories: { breakfast: [], lunch: [], dinner: [], snacks: [] },
      }
      weeks.value.push(week)
      showToast(`${week.label} added!`)
      return week
    })
  }

  async function copyWeek(sourceWeekId) {
    const source = weeks.value.find(w => w.id === sourceWeekId)
    if (!source) return null
    const n = weeks.value.length + 1
    return await withSync(async () => {
      const wRow = await sbInsert('weeks', { label: `Week ${n}`, dates: '', date_from: null, date_to: null })
      const newWeek = {
        id: wRow.id, label: wRow.label, dates: '',
        dateFrom: null, dateTo: null,
        createdAt: new Date(wRow.created_at).getTime(),
        categories: { breakfast: [], lunch: [], dinner: [], snacks: [] },
      }
      let pos = 0
      for (const [cat, foods] of Object.entries(source.categories)) {
        for (const food of foods) {
          const fRow = await sbInsert('week_foods', {
            week_id: wRow.id, category: cat,
            recipe_id: food.recipeId, name: food.name, emoji: food.emoji,
            custom_ingredients: food.customIngredients || [],
            synced_from_calendar: false, position: pos++,
          })
          newWeek.categories[cat].push({
            id: fRow.id, name: fRow.name, emoji: fRow.emoji,
            recipeId: fRow.recipe_id,
            customIngredients: fRow.custom_ingredients || [],
            syncedFromCalendar: false,
          })
        }
      }
      weeks.value.push(newWeek)
      showToast(`Copied "${source.label}" → "${newWeek.label}"`)
      return newWeek
    })
  }

  async function updateWeekLabel(weekId, label, dates, dateFrom = null, dateTo = null) {
    const week = weeks.value.find(w => w.id === weekId)
    if (!week) return
    const updates = {}
    if (label !== undefined) { week.label = label.trim() || week.label; updates.label = week.label }
    if (dates !== undefined) { week.dates = dates.trim(); updates.dates = week.dates }
    if (dateFrom !== null && dateTo !== null) {
      const f = new Date(dateFrom); f.setHours(0,0,0,0)
      const t = new Date(dateTo);   t.setHours(0,0,0,0)
      week.dateFrom = f.getTime(); week.dateTo = t.getTime()
      updates.date_from = week.dateFrom; updates.date_to = week.dateTo
      // Auto-derive the human-readable display string from the date range
      // so WeekCard shows it even when `dates` param is undefined
      if (dates === undefined) {
        week.dates = _formatDateRange(f, t)
        updates.dates = week.dates
      }
    }
    withSync(() => sbUpdate('weeks', weekId, updates))
    showToast('Week updated')
    syncCalendarToWeeks()
  }

  async function deleteWeek(weekId) {
    const week = weeks.value.find(w => w.id === weekId)
    if (!week) return
    weeks.value = weeks.value.filter(w => w.id !== weekId)
    const prefix = `${weekId}:`
    for (const key of Object.keys(checkedIngredients.value)) {
      if (key.startsWith(prefix)) delete checkedIngredients.value[key]
    }
    for (const key of Object.keys(ingredientComments.value)) {
      if (key.startsWith(prefix)) delete ingredientComments.value[key]
    }
    delete lastActivityAt.value[weekId]
    withSync(() => sbDelete('weeks', weekId))
    showToast(`"${week.label}" deleted`, 'info')
  }

  // ── Food item actions ──────────────────────────────────────────────────
  async function addFoodToWeek(weekId, category, payload) {
    const week = weeks.value.find(w => w.id === weekId)
    if (!week || !week.categories[category]) return null
    if (payload.recipeId) {
      const exists = week.categories[category].some(f => f.recipeId === payload.recipeId)
      if (exists) {
        showToast(`"${payload.name}" is already in ${CAT_META[category].label}`, 'info')
        return null
      }
    }
    return await withSync(async () => {
      const pos = week.categories[category].length
      const row = await sbInsert('week_foods', {
        week_id: weekId, category,
        recipe_id: payload.recipeId || null,
        name: payload.name.trim(),
        emoji: payload.emoji || '🍽️',
        custom_ingredients: payload.customIngredients || [],
        synced_from_calendar: payload.syncedFromCalendar || false,
        position: pos,
      })
      const food = {
        id: row.id, name: row.name, emoji: row.emoji,
        recipeId: row.recipe_id,
        customIngredients: row.custom_ingredients || [],
        syncedFromCalendar: row.synced_from_calendar || false,
      }
      week.categories[category].push(food)
      showToast(`"${food.name}" added to ${CAT_META[category].label}`)
      return food
    })
  }

  async function removeFoodFromWeek(weekId, category, foodId) {
    const week = weeks.value.find(w => w.id === weekId)
    if (!week) return
    week.categories[category] = week.categories[category].filter(f => f.id !== foodId)
    const prefix = `${weekId}:${foodId}:`
    for (const key of Object.keys(checkedIngredients.value)) {
      if (key.startsWith(prefix)) delete checkedIngredients.value[key]
    }
    for (const key of Object.keys(ingredientComments.value)) {
      if (key.startsWith(prefix)) delete ingredientComments.value[key]
    }
    withSync(() => sbDelete('week_foods', foodId))
    showToast('Item removed', 'info')
  }

  function getFoodIngredients(food) {
    if (food.recipeId) {
      const recipe = getRecipeById(food.recipeId)
      return recipe ? recipe.ingredients : []
    }
    return food.customIngredients || []
  }

  // ── Ingredient checkbox ────────────────────────────────────────────────
  async function toggleIngredient(weekId, foodId, ingIndex) {
    const key = `${weekId}:${foodId}:${ingIndex}`
    const isNowChecked = !checkedIngredients.value[key]
    checkedIngredients.value[key] = isNowChecked
    lastActivityAt.value[weekId] = Date.now()
    touchList()
    if (isNowChecked) {
      withSync(() =>
        db().from('checked_ingredients')
          .insert({ week_id: weekId, food_id: foodId, ing_index: ingIndex })
          .then(({ error }) => { if (error && error.code !== '23505') throw error })
      )
    } else {
      withSync(() =>
        db().from('checked_ingredients')
          .delete().eq('week_id', weekId).eq('food_id', foodId).eq('ing_index', ingIndex)
          .then(({ error }) => { if (error) throw error })
      )
    }
  }

  function isIngredientChecked(weekId, foodId, ingIndex) {
    return !!checkedIngredients.value[`${weekId}:${foodId}:${ingIndex}`]
  }

  async function clearWeekSelections(weekId, silent = false) {
    const prefix = `${weekId}:`
    for (const key of Object.keys(checkedIngredients.value)) {
      if (key.startsWith(prefix)) delete checkedIngredients.value[key]
    }
    delete lastActivityAt.value[weekId]
    touchList()
    withSync(() =>
      db().from('checked_ingredients').delete().eq('week_id', weekId)
        .then(({ error }) => { if (error) throw error })
    )
    if (!silent) showToast('All selections cleared', 'info')
  }

  function getCheckedCountForWeek(weekId) {
    const prefix = `${weekId}:`
    return Object.entries(checkedIngredients.value).filter(([k, v]) => k.startsWith(prefix) && v).length
  }

  function getCheckedCountForFood(weekId, foodId) {
    const prefix = `${weekId}:${foodId}:`
    return Object.entries(checkedIngredients.value).filter(([k, v]) => k.startsWith(prefix) && v).length
  }

  // ── Item settings: store, "always at home", note — by item NAME ─────────
  function _setting(name) {
    return itemSettings.value[normIng(name)] || null
  }

  /** Save one item's settings row (full row, so nothing else is wiped). */
  function _saveSetting(key, patch) {
    if (!restockReady.value) { showToast('Run the one-time database update first (see the Shopping list tab)', 'error'); return }
    const cur = itemSettings.value[key] || { store_id: null, basic: false, note: null }
    const next = { ...cur, ...patch }
    itemSettings.value[key] = next
    withSync(() => sb(db().from('item_settings').upsert({
      key, store_id: next.store_id ?? null, basic: !!next.basic, note: next.note || null,
    })))
  }

  function storeForName(name) {
    const sid = _setting(name)?.store_id
    return sid && stores.value.some(s => s.id === sid) ? sid : null
  }

  function setStoreForName(name, storeId) {
    const key = normIng(name)
    if (key) _saveSetting(key, { store_id: storeId ?? null })
  }

  function isBasic(name) {
    return !!_setting(name)?.basic
  }

  function toggleBasic(name) {
    const key = normIng(name)
    const nowBasic = !itemSettings.value[key]?.basic
    _saveSetting(key, { basic: nowBasic })
    showToast(nowBasic ? `${cleanIngName(name)} marked as always at home` : `${cleanIngName(name)} will show in ingredient lists again`, 'info')
  }

  function getNote(name) {
    return _setting(name)?.note || ''
  }

  function setNote(name, text) {
    const key = normIng(name)
    if (key) _saveSetting(key, { note: (text || '').trim() || null })
  }

  // ── Store management ───────────────────────────────────────────────────
  async function addStore(payload) {
    const s = {
      id:       's' + Date.now(),
      name:     payload.name.trim(),
      emoji:    payload.emoji || '🏬',
      color:    payload.color || '#888888',
      position: stores.value.length,
    }
    return await withSync(async () => {
      await sb(db().from('stores').insert(s))
      stores.value.push(s)
      showToast(`"${s.name}" added`)
      return s
    })
  }

  async function updateStore(storeId, payload) {
    const idx = stores.value.findIndex(s => s.id === storeId)
    if (idx === -1) return
    stores.value[idx] = { ...stores.value[idx], ...payload }
    withSync(() => sb(db().from('stores').update(payload).eq('id', storeId)))
    showToast(`"${payload.name}" updated`)
  }

  /** Move every item tagged with one store to another (used before deleting a store). */
  async function reassignStore(fromId, toId) {
    for (const v of Object.values(itemSettings.value)) if (v.store_id === fromId) v.store_id = toId
    withSync(() => sb(db().from('item_settings').update({ store_id: toId }).eq('store_id', fromId)))
  }

  async function deleteStore(storeId) {
    stores.value = stores.value.filter(s => s.id !== storeId)
    for (const v of Object.values(itemSettings.value)) if (v.store_id === storeId) v.store_id = null
    withSync(() => sb(db().from('stores').delete().eq('id', storeId)))   // item_settings.store_id → NULL in the DB
    showToast('Store removed', 'info')
  }

  function storeUsageCount(storeId) {
    return Object.values(itemSettings.value).filter(v => v.store_id === storeId).length
  }

  // ── Staples (the "Running low?" buttons) ───────────────────────────────
  const sectionOrder = ref([])   // category names in the order you arranged them (app_meta.section_order)

  const staplesBySection = computed(() => {
    const out = []
    for (const s of staples.value) {
      const sec = s.section || 'Other'
      let g = out.find(x => x.section === sec)
      if (!g) { g = { section: sec, items: [] }; out.push(g) }
      g.items.push(s)
    }
    // Items A–Z within each category
    for (const g of out) g.items.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
    // Arranged categories first, in your order; new ones after, as they appeared
    const rank = (name) => { const i = sectionOrder.value.indexOf(name); return i < 0 ? Infinity : i }
    return out
      .map((g, i) => ({ g, i }))
      .sort((a, b) => rank(a.g.section) - rank(b.g.section) || a.i - b.i)
      .map(x => x.g)
  })

  function _saveSectionOrder(names) {
    sectionOrder.value = names
    withSync(() => sb(db().from('app_meta').upsert({ key: 'section_order', value: { names } })))
  }

  /** Move a category up (-1) or down (+1). */
  function moveSection(name, dir) {
    const names = staplesBySection.value.map(g => g.section)
    const i = names.indexOf(name)
    const j = i + dir
    if (i < 0 || j < 0 || j >= names.length) return
    ;[names[i], names[j]] = [names[j], names[i]]
    _saveSectionOrder(names)
  }

  /** Rename a category. Renaming onto an existing category merges the two. */
  function renameSection(oldName, newName) {
    const to = (newName || '').trim()
    if (!to || to === oldName) return false
    const merging = staplesBySection.value.some(g => g.section === to)
    for (const st of staples.value) if ((st.section || 'Other') === oldName) st.section = to
    withSync(() => sb(db().from('staples').update({ section: to }).eq('section', oldName)))
    const names = staplesBySection.value.map(g => g.section)
    _saveSectionOrder(names)
    showToast(merging ? `Moved ${oldName} into ${to}` : `Renamed to ${to}`)
    return true
  }

  /** Delete a category and the items in it (items already on the shopping list stay there). */
  function deleteSection(name) {
    const count = staples.value.filter(st => (st.section || 'Other') === name).length
    staples.value = staples.value.filter(st => (st.section || 'Other') !== name)
    withSync(() => sb(db().from('staples').delete().eq('section', name)))
    _saveSectionOrder(sectionOrder.value.filter(n => n !== name))
    showToast(`Deleted ${name} (${count} item${count !== 1 ? 's' : ''})`, 'info')
  }

  // ── Shopping list notes (one shared note at the bottom of the list) ──
  const listNotes = ref('')
  let _notesTimer = null
  let _notesEditingUntil = 0

  function setListNotes(text) {
    listNotes.value = text
    _notesEditingUntil = Date.now() + 4000      // don't let a background refresh overwrite what you're typing
    touchList()
    clearTimeout(_notesTimer)
    _notesTimer = setTimeout(() => {
      withSync(() => sb(db().from('app_meta').upsert({ key: 'list_notes', value: { text: listNotes.value } })))
    }, 800)
  }

  function addStaple(name, section) {
    if (!restockReady.value) return null
    const key = normIng(name)
    if (!key) return null
    if (staples.value.some(s => s.key === key)) {
      showToast(`${cleanIngName(name)} is already in your list`, 'info')
      return null
    }
    const row = { key, name: cleanIngName(name), section: (section || '').trim() || 'Other', position: staples.value.length }
    staples.value.push({ id: key, ...row })
    withSync(() => sb(db().from('staples').insert(row)))
    return row
  }

  function removeStaple(key) {
    staples.value = staples.value.filter(s => s.key !== key)
    withSync(() => sb(db().from('staples').delete().eq('key', key)))
  }

  // ── Shopping list ──────────────────────────────────────────────────────
  function isNeeded(name) {
    return !!needed.value[normIng(name)]
  }

  function _addNeeded(key, name) {
    const item = { name: cleanIngName(name), addedAt: Date.now() }
    needed.value[key] = item
    touchList()
    withSync(() => sb(db().from('list_items').upsert({ key, name: item.name, added_at: item.addedAt })))
  }

  function _removeNeeded(key) {
    delete needed.value[key]
    touchList()
    withSync(() => sb(db().from('list_items').delete().eq('key', key)))
  }

  function toggleNeeded(name) {
    if (!restockReady.value) { showToast('Run the one-time database update first (see the top of this page)', 'error'); return }
    const key = normIng(name)
    if (!key) return
    if (needed.value[key]) _removeNeeded(key)
    else _addNeeded(key, name)
  }

  function addToList(name) {
    if (!restockReady.value) { showToast('Run the one-time database update first (see the top of this page)', 'error'); return false }
    const key = normIng(name)
    if (!key) return false
    if (shoppingKeys.value.has(key)) {
      showToast(`${cleanIngName(name)} is already on the list`, 'info')
      return false
    }
    _addNeeded(key, name)
    return true
  }

  /**
   * Everything to buy, merged by item name:
   *  - items added directly (Running low buttons / "Add an item"), and
   *  - ingredients ticked in any week's meals.
   * Nothing expires: items stay until marked bought.
   */
  const shoppingList = computed(() => {
    const map = new Map()
    const add = (key, rawName, ref, from, addedAt) => {
      let it = map.get(key)
      if (!it) { it = { key, name: cleanIngName(rawName), from: [], refs: [], addedAt: addedAt || 0 }; map.set(key, it) }
      if (from && !it.from.includes(from)) it.from.push(from)
      it.refs.push(ref)
    }
    for (const [key, n] of Object.entries(needed.value)) add(key, n.name, { type: 'needed' }, null, n.addedAt)
    for (const week of weeks.value) {
      for (const foods of Object.values(week.categories || {})) {
        for (const food of foods) {
          getFoodIngredients(food).forEach((ing, idx) => {
            const ck = `${week.id}:${food.id}:${idx}`
            if (checkedIngredients.value[ck]) add(normIng(ing), ing, { type: 'meal', ck }, food.name, 0)
          })
        }
      }
    }
    return [...map.values()].map(it => ({
      ...it,
      storeId: storeForName(it.key),
      note: itemSettings.value[it.key]?.note || '',
    }))
  })

  const shoppingKeys = computed(() => new Set(shoppingList.value.map(i => i.key)))

  function isOnList(name) {
    return shoppingKeys.value.has(normIng(name))
  }

  /** Grouped by store (in Stores order), untagged last. */
  // Each item's category comes from Running low (matched by name, so "Tomatoes"
  // from a recipe lands with the "Tomato" button's category). Anything else → Other.
  const _sectionOfKey = computed(() => Object.fromEntries(staples.value.map(st => [st.key, st.section || 'Other'])))

  /** Split a store's items into categories, in your Running low order (Other last). */
  function _bySection(items) {
    const order = staplesBySection.value.map(g => g.section)
    const map = new Map()
    for (const it of items) {
      const sec = _sectionOfKey.value[it.key] || 'Other'
      if (!map.has(sec)) map.set(sec, [])
      map.get(sec).push(it)
    }
    const rank = (name) => {
      const i = order.indexOf(name)
      if (i >= 0) return i
      return name === 'Other' ? Infinity : order.length
    }
    return [...map.entries()]
      .sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0]))
      .map(([section, list]) => ({ section, items: list }))
  }

  /**
   * Store → category → items (A–Z). Stores in the order set in Stores, untagged
   * last. `showSections` is false when the only category would be "Other".
   */
  const shoppingByStore = computed(() => {
    const groups = []
    const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
    const add = (store, items) => {
      if (!items.length) return
      const sections = _bySection(items.sort(byName))
      groups.push({ store, items, sections, showSections: !(sections.length === 1 && sections[0].section === 'Other') })
    }
    for (const st of stores.value) add(st, shoppingList.value.filter(i => i.storeId === st.id))
    add(null, shoppingList.value.filter(i => !i.storeId))
    return groups
  })

  function _setMealTick(ck, on) {
    touchList()
    const [weekId, foodId, idx] = ck.split(':').map(Number)
    if (on) {
      checkedIngredients.value[ck] = true
      withSync(() => db().from('checked_ingredients')
        .insert({ week_id: weekId, food_id: foodId, ing_index: idx })
        .then(({ error }) => { if (error && error.code !== '23505') throw error }))
    } else {
      delete checkedIngredients.value[ck]
      withSync(() => sb(db().from('checked_ingredients')
        .delete().eq('week_id', weekId).eq('food_id', foodId).eq('ing_index', idx)))
    }
  }

  function markBought(key) {
    const item = shoppingList.value.find(i => i.key === key)
    if (!item) return
    for (const r of item.refs) {
      if (r.type === 'needed') _removeNeeded(key)
      else _setMealTick(r.ck, false)
    }
    const note = itemSettings.value[key]?.note || null
    if (note) _saveSetting(key, { note: null })
    const entry = { id: newId('b'), key, name: item.name, boughtAt: Date.now(), refs: item.refs, note }
    boughtLog.value.unshift(entry)
    withSync(() => sb(db().from('bought_log').insert({
      id: entry.id, key, name: entry.name, bought_at: entry.boughtAt, refs: entry.refs, note,
    })))
  }

  function markStoreBought(storeId) {
    const group = shoppingByStore.value.find(g => (g.store?.id ?? null) === storeId)
    if (!group) return
    const keys = group.items.map(i => i.key)
    keys.forEach(markBought)
    showToast(`${keys.length} item${keys.length !== 1 ? 's' : ''} marked bought`)
  }

  /** Put a bought item back on the list (undo a mis-tap). */
  function undoBought(logId) {
    const entry = boughtLog.value.find(b => b.id === logId)
    if (!entry) return
    let restored = false
    for (const r of entry.refs || []) {
      if (r.type === 'needed') { _addNeeded(entry.key, entry.name); restored = true; continue }
      const [wId, fId] = r.ck.split(':').map(Number)
      const week = weeks.value.find(w => w.id === wId)
      const stillThere = week && Object.values(week.categories).flat().some(f => f.id === fId)
      if (stillThere) { _setMealTick(r.ck, true); restored = true }
    }
    if (!restored) _addNeeded(entry.key, entry.name)   // the meal was removed since
    if (entry.note) _saveSetting(entry.key, { note: entry.note })
    boughtLog.value = boughtLog.value.filter(b => b.id !== logId)
    withSync(() => sb(db().from('bought_log').delete().eq('id', logId)))
  }

  const recentlyBought = computed(() => {
    const cutoff = Date.now() - RECENT_BOUGHT_MS
    return boughtLog.value.filter(b => b.boughtAt >= cutoff)
  })

  /** WhatsApp message: link to tick items off, then Store → items (each once). */
  function buildWhatsAppText() {
    const today = new Date().toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })
    let msg = `🛒 *Shopping List* — ${today}\n`
    if (typeof window !== 'undefined') msg += `✅ Tick items off here: ${window.location.origin}\n`
    msg += '\n'
    for (const g of shoppingByStore.value) {
      msg += g.store ? `*${g.store.emoji} ${g.store.name}*\n` : `*🛍️ Anywhere*\n`
      for (const sec of g.sections) {
        if (g.showSections) msg += `  _${sec.section}_\n`
        for (const it of sec.items) {
          const from = it.from.length ? `  _(${it.from.join(', ')})_` : ''
          msg += `${g.showSections ? '    ' : '  '}• ${it.name}${it.note ? ` — ${it.note}` : ''}${from}\n`
        }
      }
      msg += '\n'
    }
    if (listNotes.value.trim()) msg += `📝 *Notes*\n${listNotes.value.trim()}\n\n`
    msg += `_Sent from MealPlanner_ 🥘`
    return encodeURIComponent(msg)
  }

  // ── Reset: "Start fresh" button and automatic clear after N quiet days ──
  // The list clears itself only when NOTHING on it has changed for N days
  // (adding, ticking, buying all count), so a list you're still using never vanishes.
  // Every reset is saved first and can be undone for a day.
  const DAY_MS = 24 * 60 * 60 * 1000
  const listSettings   = ref({ autoResetDays: 4 })
  const listActivityAt = ref(0)
  const lastReset      = ref(null)   // { at, auto, days, needed, ticks, bought, notes, undone, dismissed }
  let _activityTimer = null

  async function loadResetMeta(client) {
    const { data, error } = await client.from('app_meta').select('*')
      .in('key', ['list_settings', 'list_activity', 'last_reset', 'section_order', 'list_notes'])
    if (error) throw error
    const get = k => data.find(m => m.key === k)?.value
    listSettings.value   = { autoResetDays: 4, ...(get('list_settings') || {}) }
    listActivityAt.value = Number(get('list_activity')?.at || 0)
    lastReset.value      = get('last_reset') || null
    sectionOrder.value   = get('section_order')?.names || []
    if (Date.now() > _notesEditingUntil) listNotes.value = get('list_notes')?.text || ''
  }

  /** Note that the list changed (saved at most every couple of seconds). */
  function touchList() {
    listActivityAt.value = Date.now()
    if (!restockReady.value) return
    clearTimeout(_activityTimer)
    _activityTimer = setTimeout(() => {
      withSync(() => sb(db().from('app_meta').upsert({ key: 'list_activity', value: { at: listActivityAt.value } })))
    }, 2000)
  }

  async function checkAutoReset(client) {
    const days = Number(listSettings.value.autoResetDays) || 0
    if (!listActivityAt.value) {          // first run: start the clock now
      listActivityAt.value = Date.now()
      await client.from('app_meta').upsert({ key: 'list_activity', value: { at: listActivityAt.value } })
      return
    }
    if (!days) return
    if (Date.now() - listActivityAt.value < days * DAY_MS) return
    if (!shoppingList.value.length && !boughtLog.value.length && !listNotes.value.trim()) return
    await resetList({ auto: true, client })
  }

  /** Clear everything on the list and the bought history (undoable). */
  async function resetList({ auto = false, client = null } = {}) {
    const c = client || db()
    const snapshot = {
      at: Date.now(),
      auto,
      days: Number(listSettings.value.autoResetDays) || 0,
      needed: Object.entries(needed.value).map(([key, v]) => ({ key, name: v.name, added_at: v.addedAt })),
      ticks: Object.keys(checkedIngredients.value).filter(k => checkedIngredients.value[k]),
      bought: boughtLog.value.map(b => ({ id: b.id, key: b.key, name: b.name, bought_at: b.boughtAt, refs: b.refs, note: b.note || null })),
      notes: shoppingList.value.filter(i => i.note).map(i => ({ key: i.key, note: i.note })),
      listNotes: listNotes.value,
      undone: false,
      dismissed: false,
    }
    const count = shoppingList.value.length
    const run = async () => {
      await sb(c.from('app_meta').upsert({ key: 'last_reset', value: snapshot }))   // save first
      await sb(c.from('list_items').delete().not('key', 'is', null))
      await sb(c.from('checked_ingredients').delete().gte('week_id', 0))
      await sb(c.from('bought_log').delete().not('id', 'is', null))
      for (const n of snapshot.notes) {
        const cur = itemSettings.value[n.key] || {}
        await sb(c.from('item_settings').upsert({ key: n.key, store_id: cur.store_id ?? null, basic: !!cur.basic, note: null }))
      }
      await sb(c.from('app_meta').upsert({ key: 'list_notes', value: { text: '' } }))
      await sb(c.from('app_meta').upsert({ key: 'list_activity', value: { at: snapshot.at } }))
    }
    if (client) await run(); else await withSync(run)
    needed.value = {}
    checkedIngredients.value = {}
    boughtLog.value = []
    listNotes.value = ''
    for (const n of snapshot.notes) if (itemSettings.value[n.key]) itemSettings.value[n.key].note = null
    listActivityAt.value = snapshot.at
    lastReset.value = snapshot
    if (!auto) showToast(`List cleared (${count} item${count !== 1 ? 's' : ''})`, 'info')
  }

  /** Put back what the last reset cleared. */
  async function undoReset() {
    const r = lastReset.value
    if (!r || r.undone) return
    const foodIds = new Set(weeks.value.flatMap(w => Object.values(w.categories).flat().map(f => `${w.id}:${f.id}`)))
    const ticks = r.ticks.filter(ck => foodIds.has(ck.split(':').slice(0, 2).join(':')))
    await withSync(async () => {
      if (r.needed.length) await sb(db().from('list_items').upsert(r.needed))
      if (ticks.length) {
        const rows = ticks.map(ck => { const [w, f, i] = ck.split(':').map(Number); return { week_id: w, food_id: f, ing_index: i } })
        await sb(db().from('checked_ingredients').upsert(rows, { ignoreDuplicates: true }))
      }
      if (r.bought.length) await sb(db().from('bought_log').upsert(r.bought))
      for (const n of r.notes) {
        const cur = itemSettings.value[n.key] || {}
        await sb(db().from('item_settings').upsert({ key: n.key, store_id: cur.store_id ?? null, basic: !!cur.basic, note: n.note }))
      }
      if (r.listNotes) await sb(db().from('app_meta').upsert({ key: 'list_notes', value: { text: r.listNotes } }))
      await sb(db().from('app_meta').upsert({ key: 'last_reset', value: { ...r, undone: true } }))
    })
    if (r.listNotes) listNotes.value = r.listNotes
    for (const n of r.needed) needed.value[n.key] = { name: n.name, addedAt: Number(n.added_at) }
    for (const ck of ticks) checkedIngredients.value[ck] = true
    boughtLog.value = r.bought.map(b => ({ id: b.id, key: b.key, name: b.name, boughtAt: Number(b.bought_at), refs: b.refs, note: b.note }))
    for (const n of r.notes) {
      itemSettings.value[n.key] = { ...(itemSettings.value[n.key] || { store_id: null, basic: false }), note: n.note }
    }
    lastReset.value = { ...r, undone: true }
    touchList()
    showToast('List restored')
  }

  function dismissReset() {
    if (!lastReset.value) return
    lastReset.value = { ...lastReset.value, dismissed: true }
    withSync(() => sb(db().from('app_meta').upsert({ key: 'last_reset', value: lastReset.value })))
  }

  /** The "list was cleared" notice: shown for a day after a reset, until undone or dismissed. */
  const resetNotice = computed(() => {
    const r = lastReset.value
    if (!r || r.undone || r.dismissed || Date.now() - r.at > DAY_MS) return null
    return r
  })

  function setAutoResetDays(days) {
    listSettings.value = { ...listSettings.value, autoResetDays: Number(days) || 0 }
    withSync(() => sb(db().from('app_meta').upsert({ key: 'list_settings', value: listSettings.value })))
  }

  // ── Date helpers ───────────────────────────────────────────────────────
  const _MONTHS_S = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']

  function _dk(d) {
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`
  }
  function _dFromKey(k) {
    const [y, m, d] = k.split('-').map(Number)
    return new Date(y, m-1, d)
  }
  function _formatDateRange(from, to) {
    const f = from instanceof Date ? from : new Date(from)
    const t = to   instanceof Date ? to   : new Date(to)
    if (f.getMonth() === t.getMonth()) {
      return `${_MONTHS_S[f.getMonth()]} ${f.getDate()}–${t.getDate()}`
    }
    return `${_MONTHS_S[f.getMonth()]} ${f.getDate()} – ${_MONTHS_S[t.getMonth()]} ${t.getDate()}`
  }

  // ── Calendar meals ─────────────────────────────────────────────────────
  function getDayMeals(dateStr) {
    if (!calendarMeals.value[dateStr]) {
      calendarMeals.value[dateStr] = { breakfast: [], lunch: [], dinner: [], snacks: [] }
    }
    return calendarMeals.value[dateStr]
  }

  function syncCalendarToWeeks() {
    for (const [dateStr, meals] of Object.entries(calendarMeals.value)) {
      const date = _dFromKey(dateStr)
      date.setHours(0,0,0,0)
      const dayTs = date.getTime()
      const week  = weeks.value.find(w =>
        w.dateFrom != null && w.dateTo != null &&
        dayTs >= w.dateFrom && dayTs <= w.dateTo
      )
      if (!week) continue
      for (const [cat, items] of Object.entries(meals)) {
        if (!week.categories[cat]) continue
        for (const item of items) {
          if (!week.categories[cat].find(f => f.recipeId === item.recipeId)) {
            addFoodToWeek(week.id, cat, {
              name: item.name, emoji: item.emoji,
              recipeId: item.recipeId, customIngredients: [],
              syncedFromCalendar: true,
            })
          }
        }
      }
    }
  }

  async function addRecipeToDay(dateStr, category, recipe) {
    if (!CATEGORIES.includes(category)) return
    const day = getDayMeals(dateStr)
    if (day[category].find(i => i.recipeId === recipe.id)) {
      showToast(`"${recipe.name}" is already on this day`, 'info')
      return
    }
    day[category].push({ recipeId: recipe.id, name: recipe.name, emoji: recipe.emoji })
    // Persist to Supabase
    withSync(() =>
      db().from('calendar_meals')
        .insert({ date_str: dateStr, category, recipe_id: recipe.id, name: recipe.name, emoji: recipe.emoji })
        .then(({ error }) => { if (error) throw error })
    )
    syncCalendarToWeeks()
    showToast(`"${recipe.name}" added to calendar`)
  }

  async function removeRecipeFromDay(dateStr, category, index) {
    const day = calendarMeals.value[dateStr]
    if (!day?.[category]) return
    const removed = day[category][index]
    day[category].splice(index, 1)
    // Persist deletion
    withSync(() =>
      db().from('calendar_meals')
        .delete().eq('date_str', dateStr).eq('category', category).eq('recipe_id', removed?.recipeId)
        .then(({ error }) => { if (error) throw error })
    )
    if (removed?.recipeId != null) {
      _syncCalendarRemovalToWeeks(category, removed.recipeId)
    }
    showToast('Removed from calendar', 'info')
  }

  function _syncCalendarRemovalToWeeks(category, recipeId) {
    for (const week of weeks.value) {
      if (!week.dateFrom || !week.dateTo) continue
      const foodIdx = week.categories[category]?.findIndex(
        f => f.recipeId === recipeId && f.syncedFromCalendar
      )
      if (foodIdx === -1 || foodIdx == null) continue
      const stillExists = Object.entries(calendarMeals.value).some(([ds, meals]) => {
        const d = _dFromKey(ds); d.setHours(0,0,0,0)
        const ts = d.getTime()
        return ts >= week.dateFrom && ts <= week.dateTo &&
          (meals[category] || []).some(i => i.recipeId === recipeId)
      })
      if (!stillExists) {
        const food = week.categories[category][foodIdx]
        week.categories[category].splice(foodIdx, 1)
        const prefix = `${week.id}:${food.id}:`
        for (const key of Object.keys(checkedIngredients.value)) {
          if (key.startsWith(prefix)) delete checkedIngredients.value[key]
        }
        withSync(() => sbDelete('week_foods', food.id))
      }
    }
  }

  async function addRecipeToWeek(weekId, category, recipeId, calendarDateStr = null) {
    const recipe = getRecipeById(recipeId)
    if (!recipe) return
    const week = weeks.value.find(w => w.id === weekId)
    if (!week) return
    if (!week.categories[category].find(f => f.recipeId === recipeId)) {
      await addFoodToWeek(weekId, category, {
        name: recipe.name, emoji: recipe.emoji,
        recipeId: recipe.id, customIngredients: [],
      })
    } else {
      showToast(`"${recipe.name}" is already in ${CAT_META[category].label}`, 'info')
    }
    if (calendarDateStr) {
      await addRecipeToDay(calendarDateStr, category, recipe)
    }
  }

  function weekHasCalendarData(weekId) {
    const week = weeks.value.find(w => w.id === weekId)
    if (!week?.dateFrom || !week?.dateTo) return false
    for (const [dateStr, meals] of Object.entries(calendarMeals.value)) {
      const date = _dFromKey(dateStr); date.setHours(0,0,0,0)
      const dayTs = date.getTime()
      if (dayTs >= week.dateFrom && dayTs <= week.dateTo) {
        if (Object.values(meals).some(a => a.length > 0)) return true
      }
    }
    return false
  }

  // ── Computed ───────────────────────────────────────────────────────────
  const totalRecipes = computed(() => recipes.value.length)
  const totalWeeks   = computed(() => weeks.value.length)

  return {
    // State
    recipes, weeks, stores, recipeStores, checkedIngredients,
    calendarMeals, toast, syncStatus, staples, restockReady,

    // Recipe
    addRecipe, updateRecipe, deleteRecipe, getRecipeById,

    // Week
    addWeek, copyWeek, updateWeekLabel, deleteWeek,

    // Food
    addFoodToWeek, removeFoodFromWeek, getFoodIngredients,

    // Ingredients
    toggleIngredient, isIngredientChecked, clearWeekSelections,
    getCheckedCountForWeek, getCheckedCountForFood,

    // Stores
    addStore, updateStore, deleteStore, reassignStore, storeUsageCount,
    storeForName, setStoreForName,

    // Notes & basics
    getNote, setNote, isBasic, toggleBasic,

    // Staples (Running low)
    staplesBySection, addStaple, removeStaple,
    moveSection, renameSection, deleteSection,
    listNotes, setListNotes,

    // Shopping list
    isNeeded, toggleNeeded, addToList, isOnList, shoppingKeys,
    shoppingList, shoppingByStore, markBought, markStoreBought,
    undoBought, recentlyBought, buildWhatsAppText,

    // Reset
    listSettings, resetList, undoReset, dismissReset, resetNotice, setAutoResetDays,

    // Calendar
    getDayMeals, addRecipeToDay, removeRecipeFromDay,
    syncCalendarToWeeks, addRecipeToWeek, weekHasCalendarData,
    _dk, _dFromKey, _formatDateRange,

    // Computed
    totalRecipes, totalWeeks, recipesByCategory,

    // Sync
    syncStatus, initFromServer, refreshIfStale,
    liveStatus, refreshing, lastRefreshAt, manualRefresh,

    // Utils
    showToast,
  }
})
