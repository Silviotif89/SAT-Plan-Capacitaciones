(() => {
  'use strict'

  const CONFIG = window.SAT_CONFIG || {}
  const TABLE = 'sat_november_2026_plans'
  const LEGACY_STORAGE_KEY = 'sat-november-2026-online-v1'
  const ADMIN_SESSION_KEY = 'sat-november-admin-session'
  const REGIONS = {
    'Pacífico': ['Chinandega', 'León', 'Managua', 'Masaya', 'Rivas', 'Carazo', 'Granada'],
    'Norte': ['Jinotega', 'Matagalpa', 'Nueva Segovia', 'Estelí', 'Madriz'],
    'Centro y Sureste': ['Boaco', 'Chontales', 'Río San Juan'],
    'Costa Caribe': ['RACCN', 'RACCS']
  }
  const DELEGATIONS = Object.values(REGIONS).flat()
  const displayDelegationName = delegation => delegation
  const PROVIDERS = ['INTUR CENTRAL', 'INATEC', 'MIFIC', 'MINSA', 'SETEC', 'BOMBEROS', 'POLICÍA', 'Cruz Blanca', 'Delegación Departamental', 'Otra institución']
  const ACTIVITY_TYPES = ['Capacitación', 'Taller', 'Curso', 'Seminario', 'Charla', 'Asistencia técnica', 'Otra']
  const MODALITIES = ['Presencial', 'Virtual', 'Híbrida']
  const DDT_FACILITATORS = ['Tania Rodríguez', 'Raúl Zambrana', 'Silvio Rodriguez', 'Karla Aburto', 'Andrea Guatemala', 'Patricia Hernández', 'Maria Guadalupe Munguia']
  const configured = Boolean(CONFIG.supabaseUrl && CONFIG.publishableKey)
  const $ = id => document.getElementById(id)
  const clone = value => JSON.parse(JSON.stringify(value))
  const makeId = () => crypto.randomUUID ? crypto.randomUUID() : `sat-${Date.now()}-${Math.random().toString(36).slice(2)}`
  const now = () => new Date().toISOString()
  const formatDateTime = value => value ? new Intl.DateTimeFormat('es-NI', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value)) : 'Pendiente'
  const isCancelled = item => String(item?.status || '').toUpperCase() === 'CANCELADA'
  const activeActivities = items => (items || []).filter(item => !item.draft && !isCancelled(item))
  const hasActivitiesToSubmit = items => (items || []).some(item => item.draft || !isCancelled(item))
  const isNoActivitiesDeclaration = value => value?.status === 'ENVIADO' && Array.isArray(value.activities) && !hasActivitiesToSubmit(value.activities)
  const cancelledActivities = items => (items || []).filter(isCancelled)
  const blankActivity = () => ({ id: makeId(), draft: true, activityType: 'Capacitación', topic: '', date: selectedPlanPeriod + '-02', additionalDates: '', startTime: '08:00', endTime: '12:00', municipality: '', location: '', modality: 'Presencial', trainingProvider: '', ddtFacilitator: '', participatingInstitutions: '', responsible: '', projectedParticipants: 25, observations: '' })
  const blankPlan = delegation => ({ remoteId: '', remoteUpdatedAt: '', editToken: makeId(), region: regionFor(delegation), delegation, registrantName: '', registrantRole: '', registrantEmail: '', registrantPhone: '', status: 'BORRADOR', activities: [], localDirty: false, createdAt: now(), updatedAt: now() })
  function hasPlanData(value) {
    return Boolean(
      [value?.registrantName, value?.registrantRole, value?.registrantEmail, value?.registrantPhone].some(item => String(item || '').trim())
      || (Array.isArray(value?.activities) && value.activities.length)
    )
  }

  let legacyStoreLoaded = false
  let store = loadLegacyStore()
  const periodMonths = 'Enero Febrero Marzo Abril Mayo Junio Julio Agosto Septiembre Octubre Noviembre Diciembre'.split(' ')
  let adminPeriod = '2026-11'
  let adminRequest = 0
  let participantRoster = null
  let delegationSession = null
  let delegationRefreshPromise = null
  let delegationRefreshSession = null
  let delegationAccount = null
  let selectedPlanPeriod = '2026-11'
  let activeDelegationStep = 1
  let delegationCanEdit = false
  let adminRows = []
  let ddtActivities = []
  let savePlanQueue = Promise.resolve()
  let pendingNoActivitiesSubmission = false
  let editingActivityId = null
  let editingSnapshot = null
  let editingDirtySnapshot = false
  let pendingCancel = null

  function activitiesForPlanSummary(current) {
    return (current?.activities || []).filter(item => !item.draft || (editingSnapshot && item.id === editingActivityId))
  }

  function periodLabel(period) {
    const [year, month] = String(period || '2026-11').split('-').map(Number)
    if (!year || !month || month < 1 || month > 12) return 'Noviembre 2026'
    return `${periodMonths[month - 1]} ${year}`
  }
  function setAdminPeriod(period) {
    if (!/^\d{4}-\d{2}$/.test(String(period || ''))) return
    adminPeriod = String(period)
    const [year, month] = adminPeriod.split('-').map(Number)
    $('periodMonth').textContent = periodMonths[month - 1]
    $('periodYear').textContent = year
    $('periodBrowseYear').textContent = year
    $('periodYearPrev').disabled = year <= 1
    $('periodYearNext').disabled = year >= 9999
    $('periodPrev').disabled = year === 1 && month === 1
    $('periodNext').disabled = year === 9999 && month === 12
    $('periodMonths').querySelectorAll('button').forEach((button, index) => {
      button.setAttribute('aria-pressed', String(index + 1 === month))
    })
  }
  function isDateInPeriod(value, period = adminPeriod) {
    const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''))
    if (!date || `${date[1]}-${date[2]}` !== String(period || '').slice(0, 7)) return false
    const year = Number(date[1]), month = Number(date[2]), day = Number(date[3])
    return year > 0 && month >= 1 && month <= 12 && day >= 1 && day <= new Date(year, month, 0).getDate()
  }

  function regionFor(delegation) { return Object.keys(REGIONS).find(region => REGIONS[region].includes(delegation)) || 'Pacífico' }
  function normalizeActivityProvider(activity) {
    if (activity?.trainingProvider === 'INTUR') activity.trainingProvider = 'INTUR CENTRAL'
    if (!activity.status) activity.status = 'PROGRAMADA'
    return activity
  }
  function migrateProviderNames(saved) {
    Object.values(saved.plans || {}).forEach(savedPlan => (savedPlan.activities || []).forEach(normalizeActivityProvider))
    return saved
  }
  function loadLegacyStore() {
    let saved = null
    try {
      saved = JSON.parse(localStorage.getItem(LEGACY_STORAGE_KEY) || 'null')
    } catch (_) { /* Se inicia sin datos locales. */ }
    try { localStorage.removeItem(LEGACY_STORAGE_KEY) } catch (_) { /* El almacenamiento local puede estar deshabilitado. */ }
    if (saved && saved.plans) {
      legacyStoreLoaded = Object.keys(saved.plans).length > 0
      return migrateProviderNames(saved)
    }
    return { selectedDelegation: 'Chinandega', plans: {} }
  }
  function plan() {
    const name = store.selectedDelegation || 'Chinandega'
    const key = selectedPlanPeriod === '2026-11' ? name : name + '|' + selectedPlanPeriod
    if (!store.plans[key]) store.plans[key] = blankPlan(name)
    return store.plans[key]
  }
  function toast(message) {
    const element = $('toast'); element.textContent = message; element.classList.add('show')
    clearTimeout(toast.timer); toast.timer = setTimeout(() => element.classList.remove('show'), 3200)
  }
  function setOptions(select, values, selected) {
    select.replaceChildren(...values.map(value => new Option(value, value)))
    select.value = selected
  }
  function updateInMemoryPlanAndRender() {
    const current = plan()
    current.localDirty = true
    current.updatedAt = now()
    renderSummary()
    $('saveMessage').textContent = current.status === 'ENVIADO'
      ? 'Hay cambios sin guardar. Presioná «Guardar cambios» para actualizarlos en Supabase.'
      : 'Cambios en curso. Guardá cada capacitación en Supabase y enviá el plan a la DDT cuando esté completo.'
  }
  function apiHeaders(token, editToken) {
    const headers = { apikey: CONFIG.publishableKey, Authorization: `Bearer ${token || CONFIG.publishableKey}`, 'Content-Type': 'application/json' }
    if (editToken) headers['x-edit-token'] = editToken
    return headers
  }
  function delegationSessionExpiredError(cause) {
    const error = new Error('La sesión de la delegación venció y no pudo renovarse. La actividad sigue en pantalla; mantené esta página abierta y volvé a ingresar para guardar de nuevo.')
    error.status = 401
    error.code = 'session_expired'
    error.sessionExpired = true
    if (cause) error.cause = cause
    return error
  }
  async function refreshDelegationSession() {
    const activeSession = delegationSession
    if (!activeSession?.refresh_token) throw delegationSessionExpiredError()
    if (delegationRefreshPromise && delegationRefreshSession !== activeSession) {
      try { await delegationRefreshPromise } catch (_) { /* La nueva sesión debe intentar renovar su propio token. */ }
      return await refreshDelegationSession()
    }
    if (!delegationRefreshPromise) {
      delegationRefreshSession = activeSession
      const refreshPromise = (async () => {
        try {
          const response = await fetch(`${CONFIG.supabaseUrl}/auth/v1/token?grant_type=refresh_token`, {
            method: 'POST',
            headers: { apikey: CONFIG.publishableKey, Authorization: `Bearer ${CONFIG.publishableKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ refresh_token: activeSession.refresh_token })
          })
          const text = await response.text()
          let body = null
          try { body = text ? JSON.parse(text) : null } catch (_) { body = { message: text || `Error ${response.status}` } }
          if (!response.ok || !body?.access_token) throw new Error(body?.message || body?.error_description || 'Supabase no aceptó la renovación de sesión.')
          if (delegationSession !== activeSession) throw new Error('La sesión cambió durante la renovación.')
          Object.assign(activeSession, body)
          return activeSession.access_token
        } catch (error) { throw delegationSessionExpiredError(error) }
      })()
      let sharedRefreshPromise
      sharedRefreshPromise = refreshPromise.finally(() => {
        if (delegationRefreshPromise === sharedRefreshPromise) {
          delegationRefreshPromise = null
          delegationRefreshSession = null
        }
      })
      delegationRefreshPromise = sharedRefreshPromise
    }
    return await delegationRefreshPromise
  }
  async function api(path, options = {}, token = '', editToken = '') {
    const sessionForToken = delegationSession?.access_token === token ? delegationSession : null
    const request = accessToken => fetch(`${CONFIG.supabaseUrl}${path}`, { ...options, headers: { ...apiHeaders(accessToken, editToken), ...(options.headers || {}) } })
    let response = await request(token)
    if (response.status === 401 && sessionForToken && delegationSession === sessionForToken) {
      const retryToken = sessionForToken.access_token !== token ? sessionForToken.access_token : await refreshDelegationSession()
      response = await request(retryToken)
      if (response.status === 401) throw delegationSessionExpiredError()
    }
    const text = await response.text()
    let body = null
    try { body = text ? JSON.parse(text) : null } catch (_) { body = { message: text || `Error ${response.status}` } }
    if (!response.ok) { const error = new Error(body?.message || body?.error_description || `Error ${response.status}`); error.status = response.status; error.code = body?.code || ''; throw error }
    return body
  }
  function activitiesFromRemote(row) { return (row.activities || []).map(item => normalizeActivityProvider(clone(item))) }
  function mergeRemoteActivities(localItems, remoteItems) {
    const localById = new Map((localItems || []).map(item => [item.id, item]))
    const merged = (remoteItems || []).map(remoteItem => {
      const localItem = localById.get(remoteItem.id)
      if (!localItem) return clone(remoteItem)
      localById.delete(remoteItem.id)
      const result = localItem.draft ? { ...remoteItem, ...localItem } : { ...localItem, ...remoteItem }
      if (isCancelled(remoteItem)) Object.assign(result, { status: 'CANCELADA', cancellationReason: remoteItem.cancellationReason, cancelledAt: remoteItem.cancelledAt, cancelledBy: remoteItem.cancelledBy, cancelledByRole: remoteItem.cancelledByRole })
      return result
    })
    return [...merged, ...[...localById.values()].filter(item => item.draft)]
  }
  function mergePlanFromRemote(localPlan, row) {
    localPlan.remoteId = row.id; localPlan.remoteUpdatedAt = row.updated_at || localPlan.remoteUpdatedAt
    localPlan.updatedAt = row.updated_at || localPlan.updatedAt; localPlan.createdAt = row.created_at || localPlan.createdAt
    localPlan.region = row.region || localPlan.region; localPlan.delegation = row.delegation || localPlan.delegation
    localPlan.registrantName = localPlan.registrantName || row.registrant_name || ''
    localPlan.registrantRole = localPlan.registrantRole || row.registrant_role || ''
    localPlan.registrantEmail = localPlan.registrantEmail || row.registrant_email || ''
    localPlan.registrantPhone = localPlan.registrantPhone || row.registrant_phone || ''
    localPlan.status = row.status || localPlan.status
    localPlan.activities = mergeRemoteActivities(localPlan.activities, activitiesFromRemote(row))
    localPlan.localDirty = false
  }
  async function getDelegationPlanRow() {
    if (!delegationSession) return null
    if (selectedPlanPeriod === '2026-11') return await api('/rest/v1/rpc/sat_my_november_plan', { method: 'POST', body: '{}' }, delegationSession.access_token)
    const period = selectedPlanPeriod + '-01'
    const rows = await api(`/rest/v1/sat_monthly_plans?period=eq.${period}&delegation=eq.${encodeURIComponent(delegationAccount.delegation)}&select=*`, {}, delegationSession.access_token)
    return rows?.[0] || null
  }
  function canonicalJson(value) {
    if (Array.isArray(value)) return value.map(canonicalJson)
    if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalJson(value[key])]))
    return value
  }
  function matchesSavedPlan(row, payload) {
    const fields = ['region', 'delegation', 'registrant_name', 'registrant_role', 'registrant_email', 'registrant_phone']
    return fields.every(key => String(row[key] || '') === String(payload[key] || ''))
      && JSON.stringify(canonicalJson(row.activities || [])) === JSON.stringify(canonicalJson(payload.activities || []))
  }
  function applyDelegationPlanRow(current, row) {
    current.remoteId = row.id
    current.remoteUpdatedAt = row.updated_at || current.remoteUpdatedAt
    current.updatedAt = row.updated_at || current.updatedAt
    current.createdAt = row.created_at || current.createdAt
    current.region = row.region || current.region
    current.delegation = row.delegation || current.delegation
    current.registrantName = row.registrant_name || ''
    current.registrantRole = row.registrant_role || ''
    current.registrantEmail = row.registrant_email || ''
    current.registrantPhone = row.registrant_phone || ''
    current.status = String(row.status || 'BORRADOR').toUpperCase()
    current.activities = activitiesFromRemote(row)
    current.localDirty = false
    if (row.edit_token) current.editToken = row.edit_token
  }
  async function refreshSelectedPlanFromRemote() {
    const current = plan()
    if (delegationSession && selectedPlanPeriod === '2026-11') {
      const row = await api('/rest/v1/rpc/sat_my_november_plan', { method: 'POST', body: '{}' }, delegationSession.access_token)
      if (row) Object.assign(current, {
        remoteId: row.id, remoteUpdatedAt: row.updated_at, region: row.region,
        delegation: row.delegation, registrantName: row.registrant_name,
        registrantRole: row.registrant_role, registrantEmail: row.registrant_email,
        registrantPhone: row.registrant_phone, status: row.status,
        activities: row.activities || [], editToken: '', localDirty: false
      })
      else Object.assign(current, blankPlan(delegationAccount.delegation))
      const permission = await api(`/rest/v1/sat_plan_edit_permissions?period=eq.2026-11-01&delegation=eq.${encodeURIComponent(delegationAccount.delegation)}&select=enabled`, {}, delegationSession.access_token)
      delegationCanEdit = !row || row.status === 'BORRADOR' || permission[0]?.enabled === true
      renderPlan(); setDelegationControls()
      return true
    }
    if (delegationSession && selectedPlanPeriod !== '2026-11') {
      const period = selectedPlanPeriod + '-01'
      const rows = await api(`/rest/v1/sat_monthly_plans?period=eq.${period}&delegation=eq.${encodeURIComponent(delegationAccount.delegation)}&select=*`, {}, delegationSession.access_token)
      if (!rows.length) {
        Object.assign(current, blankPlan(delegationAccount.delegation), { delegation: delegationAccount.delegation, region: regionFor(delegationAccount.delegation), status: 'BORRADOR' })
        delegationCanEdit = true
      } else {
        const row = rows[0]
        Object.assign(current, { remoteId: row.id, remoteUpdatedAt: row.updated_at, region: row.region, delegation: row.delegation, registrantName: row.registrant_name, registrantRole: row.registrant_role, registrantEmail: row.registrant_email, registrantPhone: row.registrant_phone, status: row.status, activities: row.activities || [], editToken: row.edit_token, localDirty: false })
        const permission = await api(`/rest/v1/sat_plan_edit_permissions?period=eq.${period}&delegation=eq.${encodeURIComponent(delegationAccount.delegation)}&select=enabled`, {}, delegationSession.access_token)
        delegationCanEdit = row.status === 'BORRADOR' || permission[0]?.enabled === true
      }
      renderPlan()
      setDelegationControls()
      return true
    }
    if (!configured || !current.editToken) return false
    const query = current.remoteId ? `id=eq.${encodeURIComponent(current.remoteId)}` : `edit_token=eq.${encodeURIComponent(current.editToken)}`
    const rows = await api(`/rest/v1/${TABLE}?${query}&select=*`, {}, '', current.editToken)
    if (!rows?.length) return false
    mergePlanFromRemote(current, rows[0]); renderPlan(); return true
  }
  async function syncLegacyPlanToSupabase(legacyPlan) {
    if (!legacyStoreLoaded || !hasPlanData(legacyPlan)) return
    const current = plan()
    const hadRemoteRow = Boolean(current.remoteId)
    const remoteStatus = current.status
    if (hadRemoteRow && remoteStatus === 'ENVIADO' && !delegationCanEdit) return
    if (!hadRemoteRow) {
      Object.assign(current, clone(legacyPlan), {
        remoteId: '', remoteUpdatedAt: '',
        delegation: delegationAccount.delegation,
        region: regionFor(delegationAccount.delegation),
        status: 'BORRADOR',
        editToken: legacyPlan.editToken || current.editToken
      })
    } else {
      const sameRemoteBaseline = legacyPlan.remoteId === current.remoteId
        && Boolean(legacyPlan.remoteUpdatedAt)
        && legacyPlan.remoteUpdatedAt === current.remoteUpdatedAt
      const localChangesAreNewer = sameRemoteBaseline
        && remoteStatus === 'BORRADOR'
        && Date.parse(legacyPlan.updatedAt || '') > Date.parse(legacyPlan.remoteUpdatedAt)
      let changed = false
      for (const key of ['registrantName', 'registrantRole', 'registrantEmail', 'registrantPhone']) {
        if (legacyPlan[key] && legacyPlan[key] !== current[key] && (!current[key] || localChangesAreNewer)) { current[key] = legacyPlan[key]; changed = true }
      }
      const activityIndexes = new Map((current.activities || []).map((item, index) => [String(item.id || ''), index]))
      for (const item of legacyPlan.activities || []) {
        const index = activityIndexes.get(String(item.id || ''))
        if (index === undefined) {
          current.activities.push(clone(item))
          activityIndexes.set(String(item.id || ''), current.activities.length - 1)
          changed = true
        } else if (localChangesAreNewer && !isCancelled(current.activities[index]) && !isCancelled(item)) {
          current.activities[index] = clone(item)
          changed = true
        }
      }
      if (!changed) return
      current.status = remoteStatus
    }
    current.updatedAt = now()
    renderPlan()
    const saved = await savePlan(current.status === 'ENVIADO' ? 'ENVIADO' : 'BORRADOR')
    if (saved) {
      $('saveMessage').textContent = 'Borrador anterior recuperado y guardado en Supabase.'
      toast('El borrador anterior quedó guardado en Supabase.')
    }
  }
  function connectionBanner() {
    const box = $('connection'); box.classList.add('visible', configured ? 'ok' : 'warning')
    box.textContent = configured ? 'Conexión activa. Los borradores y planes se guardan en Supabase.' : 'Sin conexión con Supabase. El plan no se guardará; reconectá e intentá de nuevo.'
  }
  function setupSelectors() {
    setOptions($('region'), Object.keys(REGIONS), regionFor(store.selectedDelegation))
    setOptions($('delegation'), REGIONS[$('region').value], store.selectedDelegation)
    $('region').addEventListener('change', () => {
      editingActivityId = null; editingSnapshot = null; editingDirtySnapshot = false
      const first = REGIONS[$('region').value][0]
      store.selectedDelegation = first; setOptions($('delegation'), REGIONS[$('region').value], first); ensureSelectedPlan(); renderPlan(); if (delegationSession) refreshSelectedPlanFromRemote().catch(() => {})
    })
    $('delegation').addEventListener('change', () => { editingActivityId = null; editingSnapshot = null; editingDirtySnapshot = false; store.selectedDelegation = $('delegation').value; ensureSelectedPlan(); renderPlan(); if (delegationSession) refreshSelectedPlanFromRemote().catch(() => {}) })
  }
  function ensureSelectedPlan() { plan() }
  function bindProfile() {
    const map = { registrantName: 'registrantName', registrantRole: 'registrantRole', registrantEmail: 'registrantEmail', registrantPhone: 'registrantPhone' }
    Object.entries(map).forEach(([id, key]) => {
      $(id).value = plan()[key] || ''
      $(id).oninput = event => { clearFieldError(event.target); plan()[key] = event.target.value; updateInMemoryPlanAndRender() }
    })
  }
  function renderPlan() {
    const current = plan(); current.region = regionFor(current.delegation)
    $('region').value = current.region
    if (!REGIONS[current.region].includes($('delegation').value)) setOptions($('delegation'), REGIONS[current.region], current.delegation)
    $('delegation').value = current.delegation
    bindProfile(); renderActivities(); renderSummary()
  }
  function renderSummary() {
    const current = plan()
    const savedActivities = activeActivities(activitiesForPlanSummary(current))
    const noActivitiesDeclaration = isNoActivitiesDeclaration(current)
    const hasPendingChanges = Boolean(current.localDirty || current.activities.some(item => item.draft))
    $('activityCount').textContent = savedActivities.length
    $('cancelledCount').textContent = cancelledActivities(current.activities).length
    $('participantCount').textContent = savedActivities.reduce((sum, item) => sum + (Number(item.projectedParticipants) || 0), 0).toLocaleString('es-NI')
    $('delegationMetric').textContent = current.delegation
    $('headerDelegationName').textContent = delegationAccount ? displayDelegationName(delegationAccount.delegation) : getAdminSession() ? 'Consola DDT' : 'Sin sesión'
    $('selectedPeriodLabel').textContent = `▣  ${periodLabel(selectedPlanPeriod)}`
    $('periodFooter').textContent = `Plan de ${periodLabel(selectedPlanPeriod).toLocaleLowerCase('es-NI')}`
    $('lastSaved').textContent = formatDateTime(current.updatedAt)
    $('activitiesHeading').textContent = 'Capacitaciones'
    $('emptyState').querySelector('h3').textContent = noActivitiesDeclaration ? 'Aviso enviado a la DDT' : 'Aún no hay capacitaciones para este mes'
    $('emptyState').querySelector('p').textContent = noActivitiesDeclaration
      ? `La DDT recibió el aviso de que no tenés capacitaciones planificadas para ${periodLabel(selectedPlanPeriod).toLocaleLowerCase('es-NI')}.`
      : `Agregá la primera capacitación de tu delegación para ${periodLabel(selectedPlanPeriod).toLocaleLowerCase('es-NI')}.`
    const sent = current.status === 'ENVIADO'
    const readonly = Boolean(delegationSession && !delegationCanEdit)
    $('planSendPanel').classList.toggle('is-readonly', readonly)
    if (delegationSession) {
      $('connection').textContent = sent
        ? noActivitiesDeclaration
          ? 'La DDT recibió el aviso de que no hay capacitaciones planificadas para este mes.'
          : readonly
            ? 'Plan enviado a la DDT. Podés consultarlo y descargarlo.'
            : hasPendingChanges
              ? 'Hay cambios pendientes. Presioná «Guardar cambios» para registrarlos en Supabase.'
              : 'Plan enviado a la DDT. Tenés permiso para actualizarlo.'
        : 'Conexión activa. Al confirmar, el plan quedará enviado en Supabase y disponible en Acceso Admin.'
    }
    $('planStatus').textContent = noActivitiesDeclaration ? 'Sin capacitaciones · Enviado a la DDT' : hasPendingChanges ? 'Cambios sin guardar' : sent ? 'Enviado a la DDT' : current.remoteId ? 'Borrador en Supabase' : 'Cambios sin guardar'
    $('planStatus').classList.toggle('sent', current.status === 'ENVIADO' && !hasPendingChanges)
    $('registrantHelp').textContent = readonly
      ? `Este ${noActivitiesDeclaration ? 'aviso' : 'plan'} ya fue enviado. Los datos de quien registra se muestran como referencia y no se pueden cambiar.`
      : 'Escribí los datos de la persona responsable del plan. Los campos con * son necesarios.'
    $('activitiesHelp').textContent = readonly
      ? noActivitiesDeclaration
        ? 'Este mes informaste que no hay capacitaciones planificadas.'
        : 'Este plan ya fue enviado a la DDT. Podés consultar las capacitaciones y descargarlo abajo.'
      : sent
        ? 'Editá las capacitaciones autorizadas y presioná Guardar cambios para guardar todo el plan en Supabase.'
        : 'Agregá o editá las capacitaciones del mes. Cuando el plan esté completo, podrás enviarlo a la DDT.'
    $('help').hidden = readonly
    const downloadReady = Boolean(delegationSession && sent && current.remoteId && !hasPendingChanges)
    $('downloadPanel').hidden = false
    $('downloadEyebrow').textContent = hasPendingChanges ? 'Cambios sin guardar' : noActivitiesDeclaration && downloadReady ? 'Aviso enviado' : downloadReady ? 'Plan enviado' : 'Descargas del plan'
    $('downloadHeading').textContent = hasPendingChanges
      ? 'Guardá los cambios para descargar el plan actualizado'
      : noActivitiesDeclaration && downloadReady
        ? 'El aviso ya está registrado en el SAT'
        : downloadReady ? 'Tu plan ya está listo para descargar' : 'Podrás descargar el plan después de enviarlo'
    $('downloadHelp').textContent = hasPendingChanges
      ? 'La descarga se habilitará cuando Guardar cambios confirme la actualización en Supabase.'
      : noActivitiesDeclaration && downloadReady
        ? 'La DDT recibió el aviso. Podés descargar el registro en Word o Excel.'
        : downloadReady
          ? 'La DDT recibió tu plan. Elegí el formato que necesitás.'
          : 'Las descargas estarán disponibles cuando envíes el plan a la DDT.'
    $('downloadWord').disabled = !downloadReady
    $('downloadExcel').disabled = !downloadReady
    $('submitStepTitle').textContent = noActivitiesDeclaration ? 'Aviso enviado a la DDT' : sent ? 'Plan enviado a la DDT' : 'Enviar plan a la DDT'
    $('submitStepHelp').textContent = sent
      ? readonly
        ? 'La DDT recibió este plan. Podés consultarlo y descargarlo. Para hacer cambios, solicitá habilitación a la DDT.'
        : 'Presioná Guardar cambios una vez para guardar las modificaciones autorizadas en Supabase.'
      : 'Al confirmar, el plan se guardará en Supabase y quedará enviado a la DDT.'
    if (noActivitiesDeclaration) $('submitStepHelp').textContent = readonly
      ? 'La DDT recibió tu aviso de que no hay capacitaciones planificadas para este mes.'
      : 'La DDT habilitó cambios. Podés agregar las capacitaciones de este mes y guardarlas.'
    $('submitPlan').textContent = sent ? 'Guardar cambios' : 'Enviar plan a la DDT'
    $('submitPlan').hidden = readonly
    $('addFirst').hidden = readonly
    if (delegationSession && sent && readonly) $('saveMessage').textContent = noActivitiesDeclaration
      ? 'El aviso de que no hay capacitaciones planificadas fue enviado y quedó guardado en el SAT.'
      : 'Plan enviado y guardado en el SAT. Está disponible para consulta y descarga.'
    updatePlanSendSummary(noActivitiesDeclaration)
  }
  function setDelegationControls() {
    if (!delegationSession || !delegationAccount) return
    const readonly = !delegationCanEdit
    $('delegationReadOnly').hidden = !readonly
    for (const id of ['addActivityTop', 'addFirst', 'submitPlan']) $(id).hidden = readonly
    for (const id of ['region', 'delegation', 'registrantName', 'registrantRole', 'registrantEmail', 'registrantPhone']) {
      const control = $(id)
      control.disabled = readonly || id === 'region' || id === 'delegation'
    }
    document.querySelectorAll('#activities input,#activities select,#activities textarea,#activities button,[data-save-activity]').forEach(control => { control.disabled = readonly })
    $('region').value = regionFor(delegationAccount.delegation)
    $('delegation').value = delegationAccount.delegation
    $('headerDelegationName').textContent = displayDelegationName(delegationAccount.delegation)
    $('delegationPeriod').value = selectedPlanPeriod
    $('submitPlan').disabled = readonly
    $('submitPlan').textContent = plan().status === 'ENVIADO' ? 'Guardar cambios' : 'Enviar plan a la DDT'
    renderSummary()
    if (readonly) $('planStatus').textContent = isNoActivitiesDeclaration(plan()) ? 'Sin capacitaciones · Solo consulta' : 'Enviado · Solo consulta'
  }
  function updatePlanSendSummary(noActivities = false) {
    const current = plan()
    const activities = activitiesForPlanSummary(current)
    if (noActivities || isNoActivitiesDeclaration(current)) {
      const person = current.registrantName.trim() || 'persona responsable'
      $('planSendSummary').textContent = `${displayDelegationName(current.delegation)} · ${periodLabel(selectedPlanPeriod)} · Sin capacitaciones planificadas este mes · a cargo de ${person}.`
      return
    }
    const active = activities.filter(item => !isCancelled(item))
    const projected = active.reduce((sum, item) => sum + (Number(item.projectedParticipants) || 0), 0)
    const person = current.registrantName.trim() || 'persona responsable'
    $('planSendSummary').textContent = `${displayDelegationName(current.delegation)} · ${periodLabel(selectedPlanPeriod)} · ${activities.length} capacitación${activities.length === 1 ? '' : 'es'} registrada${activities.length === 1 ? '' : 's'} (${cancelledActivities(activities).length} cancelada${cancelledActivities(activities).length === 1 ? '' : 's'}) · ${projected.toLocaleString('es-NI')} participantes proyectados · a cargo de ${person}.`
  }
  function showDelegationStep(step, shouldScroll = true) {
    activeDelegationStep = Math.max(1, Math.min(2, Number(step) || 1))
    for (let number = 1; number <= 2; number += 1) {
      $(`delegationStep${number}`).hidden = number !== activeDelegationStep
      const progress = $(`stepProgress${number}`)
      const button = $(`stepNav${number}`)
      progress.classList.toggle('is-current', number === activeDelegationStep)
      progress.classList.toggle('is-complete', number < activeDelegationStep)
      if (number === activeDelegationStep) progress.setAttribute('aria-current', 'step')
      else progress.removeAttribute('aria-current')
      if (number === activeDelegationStep) button.setAttribute('aria-current', 'step')
      else button.removeAttribute('aria-current')
    }
    if (shouldScroll) {
      const heading = $(`delegationStep${activeDelegationStep}`).querySelector('h2')
      if (heading) {
        heading.setAttribute('tabindex', '-1')
        heading.focus({ preventScroll: true })
        heading.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }
    }
  }
  function registrantStepIssues() {
    const current = plan(); const issues = []
    if (!current.registrantName.trim()) issues.push({ message: 'Escribí el nombre y apellido de quien llena el plan.', target: () => $('registrantName') })
    if (!current.registrantRole.trim()) issues.push({ message: 'Escribí el cargo de la persona que registra.', target: () => $('registrantRole') })
    if (!/^\S+@\S+\.\S+$/.test(current.registrantEmail)) issues.push({ message: 'Escribí un correo válido, por ejemplo nombre@intur.gob.ni.', target: () => $('registrantEmail') })
    if (!current.registrantPhone.trim()) issues.push({ message: 'Escribí un teléfono de contacto, por ejemplo 8888-0000.', target: () => $('registrantPhone') })
    return issues
  }
  function showIssuesInStep(issues, fallbackStep) {
    const ids = issues.map(issue => { try { return issue.target?.()?.id || '' } catch (_) { return '' } })
    const profileFields = ['registrantName', 'registrantRole', 'registrantEmail', 'registrantPhone']
    const step = ids.some(id => profileFields.includes(id)) ? 1 : fallbackStep
    showDelegationStep(step)
    showValidationIssues(issues)
  }
  function requestPlanSubmission(noActivities = false) {
    const current = plan()
    if (noActivities && hasActivitiesToSubmit(current.activities)) {
      toast('Este plan tiene capacitaciones. Usá «Enviar plan a la DDT» para enviarlas.')
      return
    }
    const isDeclaration = noActivities || isNoActivitiesDeclaration(current)
    const alreadySent = current.status === 'ENVIADO'
    const issues = validatePlan(!alreadySent, isDeclaration, alreadySent)
    if (issues.length) { showIssuesInStep(issues, 2); return }
    if (alreadySent) return savePlan('ENVIADO', isDeclaration, true)
    pendingNoActivitiesSubmission = isDeclaration && !alreadySent
    updatePlanSendSummary(isDeclaration)
    $('submitConfirmTitle').textContent = alreadySent ? '¿Guardar los cambios del plan?' : isDeclaration ? '¿Enviar este aviso a la DDT?' : '¿Enviar este plan a la DDT?'
    $('submitConfirmSummary').textContent = $('planSendSummary').textContent
    $('submitConfirmHelp').textContent = alreadySent
      ? 'El plan está en Supabase. Confirmá para guardar los cambios autorizados.'
      : isDeclaration
        ? 'El aviso quedará guardado en Supabase y visible para la DDT. Si después necesitás agregar una capacitación, solicitá permiso de edición.'
        : 'El plan quedará guardado en Supabase con estado Enviado y visible en Acceso Admin.'
    $('confirmSubmitPlan').textContent = alreadySent ? 'Sí, guardar cambios' : isDeclaration ? 'Sí, enviar el aviso' : 'Sí, enviar el plan'
    $('submitConfirmDialog').showModal()
  }
  function label(text, input, help = '', className = '') {
    const wrapper = document.createElement('label'); if (className) wrapper.className = className
    wrapper.append(document.createTextNode(text), input)
    if (help) { const small = document.createElement('span'); small.className = 'field-help'; small.textContent = help; wrapper.append(small) }
    return wrapper
  }
  function inputControl(value, type = 'text') { const input = document.createElement('input'); input.type = type; input.value = value ?? ''; return input }
  function selectControl(values, value) { const select = document.createElement('select'); select.append(new Option('Seleccionar', ''), ...values.map(item => new Option(item, item))); select.value = value || ''; return select }
  function bindActivityControl(control, item, key, type = 'text') {
    control.dataset.field = key
    const update = () => { clearFieldError(control); item[key] = type === 'number' ? Math.max(0, Number(control.value) || 0) : control.value; item.draft = true; document.querySelector(`[data-add-after="${item.id}"]`)?.setAttribute('disabled', ''); $('addActivityTop').disabled = true; updateInMemoryPlanAndRender() }
    control.addEventListener('input', update)
    control.addEventListener('change', () => { update(); if (key === 'trainingProvider') renderActivities() })
    return control
  }
  function formatActivityDate(value) {
    if (!value) return '—'
    const [year, month, day] = String(value).split('-')
    return year && month && day ? `${day}/${month}/${year}` : value
  }
  function formatActivityTime(value) {
    const formatted = window.SATFormatTime12 ? window.SATFormatTime12(value) : String(value ?? '').trim()
    return formatted || '—'
  }
  function renderActivityTable(root, items, current) {
    const canManage = !delegationSession || delegationCanEdit
    const visibleItems = items.filter(item => item.id !== editingActivityId)
    if (!visibleItems.length) return
    const wrapper = document.createElement('div'); wrapper.className = 'activities-table-wrap'
    const table = document.createElement('table'); table.className = 'activities-table'
    const icon = pathData => { const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor'); svg.setAttribute('stroke-width', '2'); svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round'); const path = document.createElementNS('http://www.w3.org/2000/svg', 'path'); path.setAttribute('d', pathData); svg.append(path); return svg }
    const headers = ['#', 'Tema de capacitación', 'Fecha', 'Horario', 'Municipio', 'Lugar', 'Institución que imparte', 'Proyección', 'Estado', 'Acciones']
    const thead = document.createElement('thead'); const headerRow = document.createElement('tr')
    headers.forEach(value => headerRow.append(text('th', value))); thead.append(headerRow)
    const tbody = document.createElement('tbody')
    visibleItems.forEach((item, index) => {
      const cancelled = isCancelled(item); const row = document.createElement('tr'); if (cancelled) row.className = 'is-cancelled'
      const values = [String(index + 1), item.topic || 'Sin tema', formatActivityDate(item.date), `${formatActivityTime(item.startTime)} – ${formatActivityTime(item.endTime)}`, item.municipality || '—', item.location || '—', item.trainingProvider || '—', Number(item.projectedParticipants || 0).toLocaleString('es-NI'), cancelled ? 'Cancelada' : 'Registrada']
      values.forEach((value, cellIndex) => { const cell = document.createElement('td'); cell.dataset.label = headers[cellIndex]; if (cellIndex === 8) { const badge = text('span', value, cancelled ? 'cancelled-badge' : 'saved-pill'); cell.append(badge) } else if (cellIndex === 1 && cancelled) { cell.append(text('span', value), text('small', `Motivo: ${item.cancellationReason || 'No indicado'} · ${formatDateTime(item.cancelledAt)}`, 'cancelled-table-reason')) } else cell.textContent = value; row.append(cell) })
      const actions = document.createElement('td'); actions.dataset.label = 'Acciones'; actions.className = 'table-actions'
      if (!cancelled && canManage) {
        const edit = document.createElement('button'); edit.type = 'button'; edit.className = 'table-action edit'; edit.append(icon('M12 20h9 M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z')); edit.title = `Editar ${item.topic || 'capacitación'}`; edit.setAttribute('aria-label', edit.title)
        edit.onclick = () => { editingActivityId = item.id; editingSnapshot = clone(item); editingDirtySnapshot = Boolean(current.localDirty); renderActivities() }
        const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'table-action delete'; remove.append(icon('M3 6h18 M8 6V4h8v2 M19 6l-1 14H6L5 6 M10 11v5 M14 11v5')); remove.title = `Eliminar ${item.topic || 'capacitación'}`; remove.setAttribute('aria-label', remove.title)
        remove.onclick = () => { if (confirm('¿Eliminar esta capacitación del plan?')) { const itemIndex = current.activities.findIndex(activity => activity.id === item.id); if (itemIndex >= 0) current.activities.splice(itemIndex, 1); updateInMemoryPlanAndRender(); renderActivities() } }
        const cancel = document.createElement('button'); cancel.type = 'button'; cancel.className = 'table-action cancel'; cancel.textContent = '×'; cancel.title = `Cancelar ${item.topic || 'capacitación'}`; cancel.setAttribute('aria-label', cancel.title); cancel.disabled = !current.remoteId; cancel.onclick = () => openCancellation(current, item, 'delegate')
        actions.append(edit, remove, cancel)
      } else actions.textContent = cancelled ? '—' : 'Solo consulta'
      row.append(actions); tbody.append(row)
    })
    table.append(thead, tbody); wrapper.append(table); root.append(wrapper)
  }
  function renderActivities() {
    const root = $('activities'); root.replaceChildren(); const current = plan(); $('emptyState').hidden = hasActivitiesToSubmit(current.activities)
    const savedActivities = current.activities.filter(item => !item.draft)
    renderActivityTable(root, savedActivities, current)
    $('addActivityTop').disabled = current.activities.some(item => item.draft) || Boolean(editingActivityId)
    current.activities.forEach((item, index) => {
      if (!item.draft && item.id !== editingActivityId) return
      const cancelled = isCancelled(item)
      const article = document.createElement('article'); article.className = `activity-card${cancelled ? ' is-cancelled' : ''}`; article.dataset.activityId = item.id
      const head = document.createElement('div'); head.className = 'activity-head'
      const title = document.createElement('strong'); title.textContent = `${editingActivityId === item.id ? 'Editar capacitación' : 'Nueva capacitación'} · ${index + 1}`
      const status = document.createElement('div'); status.className = 'activity-status'
      if (cancelled) status.append(text('span', 'CANCELADA', 'cancelled-badge'))
      else if (item.draft) { const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = 'Eliminar actividad sin guardar'; remove.onclick = () => { if (confirm('¿Quitar esta actividad que todavía no se ha guardado?')) { current.activities.splice(index, 1); updateInMemoryPlanAndRender(); renderActivities() } }; status.append(remove) }
      else if (editingActivityId === item.id) { const cancelEdit = document.createElement('button'); cancelEdit.type = 'button'; cancelEdit.textContent = 'Descartar cambios'; cancelEdit.onclick = () => { const itemIndex = current.activities.findIndex(activity => activity.id === item.id); if (itemIndex >= 0 && editingSnapshot) current.activities[itemIndex] = editingSnapshot; current.localDirty = editingDirtySnapshot; editingActivityId = null; editingSnapshot = null; editingDirtySnapshot = false; renderActivities(); renderSummary() }; status.append(cancelEdit) }
      head.append(title, status)
      const grid = document.createElement('div'); grid.className = 'activity-grid'
      const activityType = bindActivityControl(selectControl(ACTIVITY_TYPES, item.activityType), item, 'activityType')
      const topic = bindActivityControl(inputControl(item.topic), item, 'topic'); topic.placeholder = 'Ej. Taller de elaboración de cócteles y aperitivos'
      const date = bindActivityControl(inputControl(item.date, 'date'), item, 'date')
      const [year, month] = selectedPlanPeriod.split('-').map(Number)
      date.min = `${selectedPlanPeriod}-01`
      date.max = `${selectedPlanPeriod}-${String(new Date(year, month, 0).getDate()).padStart(2, '0')}`
      const extraDates = bindActivityControl(inputControl(item.additionalDates), item, 'additionalDates'); extraDates.placeholder = 'Ej. 03 y 04 de noviembre de 2026'
      const start = bindActivityControl(inputControl(item.startTime, 'time'), item, 'startTime')
      const end = bindActivityControl(inputControl(item.endTime, 'time'), item, 'endTime')
      const municipality = bindActivityControl(inputControl(item.municipality), item, 'municipality'); municipality.placeholder = 'Ej. Jinotepe'
      const location = bindActivityControl(inputControl(item.location), item, 'location'); location.placeholder = 'Nombre exacto del local o dirección'
      const modality = bindActivityControl(selectControl(MODALITIES, item.modality), item, 'modality')
      const provider = bindActivityControl(selectControl(PROVIDERS, item.trainingProvider), item, 'trainingProvider')
      const participants = bindActivityControl(inputControl(item.participatingInstitutions), item, 'participatingInstitutions'); participants.placeholder = 'Ej. Delegación INTUR Carazo e INATEC'
      const responsible = bindActivityControl(inputControl(item.responsible), item, 'responsible'); responsible.placeholder = 'Ej. INATEC'
      const projection = bindActivityControl(inputControl(item.projectedParticipants, 'number'), item, 'projectedParticipants', 'number'); projection.min = '0'
      const observations = document.createElement('textarea'); observations.value = item.observations || ''; observations.placeholder = 'Cambios previstos, coordinación pendiente u otra información relevante.'; bindActivityControl(observations, item, 'observations')
      grid.append(
        label('Tipo de actividad', activityType), label('Tema de capacitación', topic, '', 'wide'), label('Fecha principal', date),
        label('Fechas adicionales', extraDates, 'Solo si la misma capacitación se realizará durante varios días.', 'wide'), label('Hora de inicio', start), label('Hora de finalización', end),
        label('Municipio', municipality), label('Lugar', location, '', 'wide'), label('Modalidad', modality),
        label('Institución que imparte', provider), label('Participan', participants, 'Instituciones o actores que acompañan la actividad.', 'wide'), label('Responsable', responsible), label('Proyección de participantes', projection, '', 'projection-only')
      )
      grid.append(label('Observaciones', observations, '', 'full'))
      if (cancelled) {
        grid.querySelectorAll('input,select,textarea').forEach(control => { control.disabled = true })
        const reason = document.createElement('div'); reason.className = 'cancelled-reason'
        reason.textContent = `Motivo: ${item.cancellationReason || 'No indicado'} · Cancelada: ${formatDateTime(item.cancelledAt)}`
        grid.append(reason)
      }
      const actions = document.createElement('div'); actions.className = 'card-save'
      const save = document.createElement('button'); save.type = 'button'; save.className = 'button secondary'; save.textContent = editingActivityId === item.id ? 'Guardar cambios' : 'Guardar actividad'; save.dataset.saveActivity = item.id; save.onclick = () => saveActivity(item)
      if (!cancelled && item.draft) actions.append(save)
      article.append(head, grid, actions); root.append(article)
    })
  }
  function addActivity() { if (plan().activities.some(item => item.draft) || editingActivityId) return; plan().activities.push(blankActivity()); updateInMemoryPlanAndRender(); renderActivities(); document.querySelector('.activity-card:last-child')?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }
  async function saveActivity(item) {
    const wasEditing = editingActivityId === item.id; const original = wasEditing ? editingSnapshot : null
    const dirtyBeforeEdit = editingDirtySnapshot
    const activityIssues = validatePlan(false).filter(issue => issue.activityId === item.id)
    if (activityIssues.length) {
      showIssuesInStep(activityIssues, 2)
      toast('Completá los campos obligatorios de esta capacitación.')
      return
    }
    const attempted = clone(item)
    item.draft = false; if (wasEditing) { editingActivityId = null; editingSnapshot = null }
    if (wasEditing) editingDirtySnapshot = false
    const keepSubmitted = delegationSession && plan().status === 'ENVIADO'
    if (!keepSubmitted) plan().status = 'BORRADOR'
    plan().updatedAt = now(); renderActivities(); renderSummary()
    $('saveMessage').textContent = keepSubmitted ? 'Guardando cambios en el plan enviado…' : 'Guardando borrador en línea…'
    const saved = await savePlan(keepSubmitted ? 'ENVIADO' : 'BORRADOR')
    if (!saved) {
      const itemIndex = plan().activities.findIndex(activity => activity.id === item.id)
      if (wasEditing && original && itemIndex >= 0) {
        attempted.draft = true
        plan().activities[itemIndex] = attempted
        editingActivityId = item.id; editingSnapshot = original; editingDirtySnapshot = dirtyBeforeEdit
        plan().localDirty = true
      } else if (itemIndex >= 0) {
        plan().activities[itemIndex].draft = true
        plan().localDirty = true
      }
      renderActivities(); renderSummary()
    }
  }
  function clearFieldError(control) {
    if (!control) return
    const wrapper = control.closest('label') || control
    wrapper.classList.remove('field-invalid'); control.removeAttribute('aria-invalid')
    wrapper.querySelector('.field-error')?.remove()
  }
  function clearValidationErrors() {
    document.querySelectorAll('.field-invalid').forEach(element => element.classList.remove('field-invalid'))
    document.querySelectorAll('[aria-invalid="true"]').forEach(element => element.removeAttribute('aria-invalid'))
    document.querySelectorAll('.field-error').forEach(element => element.remove())
  }
  function markFieldError(control, message) {
    if (!control) return null
    const wrapper = control.closest('label') || control
    wrapper.classList.add('field-invalid'); control.setAttribute('aria-invalid', 'true')
    if (!wrapper.querySelector('.field-error')) { const note = document.createElement('span'); note.className = 'field-error'; note.textContent = message; wrapper.append(note) }
    return control
  }
  function activityControl(activityId, field) {
    return [...document.querySelectorAll('[data-activity-id]')].find(card => card.dataset.activityId === activityId)?.querySelector(`[data-field="${field}"]`)
  }
  function showValidationIssues(issues) {
    clearValidationErrors()
    let first = null
    issues.forEach(issue => { const target = markFieldError(issue.target?.(), issue.message); if (!first && target) first = target })
    if (first) {
      const focusFirstError = () => { first.scrollIntoView({ behavior: 'smooth', block: 'center' }); first.focus({ preventScroll: true }) }
      if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(focusFirstError)
      else setTimeout(focusFirstError, 0)
    }
    $('saveMessage').textContent = 'Completá los campos resaltados en rojo antes de enviar el plan.'
  }
  function validatePlan(finalSubmission = false, allowNoActivities = false, allowDraftActivities = false) {
    const current = plan(); const issues = []
    const addIssue = (message, target, activityId = null) => issues.push({ message, target, activityId })
    if (!current.registrantName.trim()) addIssue('Indicá el nombre de quien registra.', () => $('registrantName'))
    if (!current.registrantRole.trim()) addIssue('Indicá el cargo.', () => $('registrantRole'))
    if (!/^\S+@\S+\.\S+$/.test(current.registrantEmail)) addIssue('Ingresá un correo válido.', () => $('registrantEmail'))
    if (!current.registrantPhone.trim()) addIssue('Indicá el teléfono.', () => $('registrantPhone'))
    if (!current.activities.length && !allowNoActivities && !isNoActivitiesDeclaration(current)) addIssue('Agregá una capacitación o avisá a la DDT que no tenés capacitaciones planificadas para este mes.', () => $('addFirst'))
    current.activities.forEach((item, index) => {
      if (item.draft && !allowDraftActivities) addIssue(`Guardá la actividad ${index + 1} antes de enviar.`, () => document.querySelector(`[data-save-activity="${item.id}"]`))
      const required = {
        activityType: 'Seleccioná el tipo de actividad', topic: 'Escribí el tema de la capacitación', date: 'Elegí la fecha principal',
        startTime: 'Indicá la hora de inicio', endTime: 'Indicá la hora de finalización', municipality: 'Escribí el municipio',
        location: 'Escribí el lugar exacto', modality: 'Seleccioná la modalidad', trainingProvider: 'Seleccioná quién impartirá la actividad',
        participatingInstitutions: 'Escribí qué instituciones participarán', responsible: 'Escribí quién será responsable'
      }
      Object.entries(required).forEach(([key, message]) => { if (!String(item[key] || '').trim()) addIssue(`${message} ${index + 1}.`, () => activityControl(item.id, key), item.id) })
      if (item.date && !String(item.date).startsWith(selectedPlanPeriod + '-')) addIssue('La fecha debe corresponder al mes seleccionado.', () => activityControl(item.id, 'date'), item.id)
      if (Number(item.projectedParticipants) <= 0) addIssue('Ingresá una proyección mayor que cero.', () => activityControl(item.id, 'projectedParticipants'), item.id)
    })
    const firstHiddenActivityIssue = finalSubmission && !current.activities.some(item => item.draft) && issues.find(issue => issue.activityId && !current.activities.find(item => item.id === issue.activityId)?.draft)
    if (firstHiddenActivityIssue && editingActivityId !== firstHiddenActivityIssue.activityId) {
      const activity = current.activities.find(item => item.id === firstHiddenActivityIssue.activityId)
      editingActivityId = activity.id; editingSnapshot = clone(activity); renderActivities()
    }
    return issues
  }
  function remotePayload(current, status, allowPendingActivities = false) {
    const activities = clone(current.activities)
    if (allowPendingActivities) activities.forEach(item => { item.draft = false })
    return { region: current.region, delegation: current.delegation, registrant_name: current.registrantName.trim(), registrant_role: current.registrantRole.trim(), registrant_email: current.registrantEmail.trim(), registrant_phone: current.registrantPhone.trim(), activities, status, edit_token: current.editToken, updated_at: now() }
  }
  async function savePlan(status, allowNoActivities = false, allowPendingActivities = false) {
    const request = savePlanQueue.then(() => savePlanNow(status, allowNoActivities, allowPendingActivities))
    savePlanQueue = request.then(() => undefined, () => undefined)
    return request
  }
  async function savePlanNow(status, allowNoActivities = false, allowPendingActivities = false) {
    const current = plan()
    const submissionPeriod = selectedPlanPeriod
    const updatingSubmittedPlan = status === 'ENVIADO' && current.status === 'ENVIADO'
    const finalSubmission = status === 'ENVIADO' && current.status !== 'ENVIADO'
    const issues = status === 'ENVIADO' ? validatePlan(finalSubmission, allowNoActivities || isNoActivitiesDeclaration(current), allowPendingActivities) : []
    if (issues.length) { showIssuesInStep(issues, 2); toast('Completá los campos resaltados en rojo.'); return false }
    if (!configured) {
      const message = 'No se guardó: falta la conexión con Supabase. El borrador no se almacena en este dispositivo.'
      $('saveMessage').textContent = message
      toast(message)
      return false
    }
    const payload = remotePayload(current, status, allowPendingActivities)
    if (delegationSession && selectedPlanPeriod !== '2026-11') {
      payload.period = selectedPlanPeriod + '-01'
    }
    const submit = $('submitPlan'); const submitText = submit.textContent
    submit.disabled = true; submit.textContent = status === 'ENVIADO' ? (current.status === 'ENVIADO' ? 'Guardando cambios…' : 'Enviando plan…') : submitText
    try {
      let rows
      const endpointTable = delegationSession && selectedPlanPeriod !== '2026-11' ? 'sat_monthly_plans' : TABLE
      const accessToken = delegationSession?.access_token || ''
      if (delegationSession && selectedPlanPeriod === '2026-11' && current.remoteId) delete payload.edit_token
      if (current.remoteId) {
        if (!current.remoteUpdatedAt) {
          const latest = await api(`/rest/v1/${endpointTable}?id=eq.${encodeURIComponent(current.remoteId)}&select=*`, {}, accessToken, delegationSession ? '' : current.editToken)
          if (!latest?.length) throw new Error('No se pudo verificar el plan en línea. Actualizá la página antes de guardar.')
          current.remoteUpdatedAt = latest[0].updated_at
        }
        rows = await api(`/rest/v1/${endpointTable}?id=eq.${encodeURIComponent(current.remoteId)}&updated_at=eq.${encodeURIComponent(current.remoteUpdatedAt)}&select=*`, { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify(payload) }, accessToken, delegationSession ? '' : current.editToken)
      }
      else rows = await api(`/rest/v1/${endpointTable}?select=*`, { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ ...payload, created_at: now() }) }, accessToken, current.editToken)
      if (!rows?.length) throw new Error('No se guardó: el plan cambió desde la última consulta. Actualizá la página, revisá los cambios y volvé a guardar para no perder información.')
      const storedStatus = String(rows[0].status || '').toUpperCase()
      current.remoteId = rows[0].id; current.remoteUpdatedAt = rows[0].updated_at || now(); if (storedStatus) current.status = storedStatus; current.updatedAt = current.remoteUpdatedAt
      if (status === 'ENVIADO' && storedStatus !== 'ENVIADO') {
        renderSummary()
        $('saveMessage').textContent = 'El plan se guardó, pero el sistema todavía no confirmó que fue enviado. Las descargas seguirán deshabilitadas. Actualizá e intentá nuevamente; si continúa, contactá a la DDT.'
        toast('El envío todavía no fue confirmado por el sistema.')
        return false
      }
      if (allowPendingActivities) {
        current.activities.forEach(item => { item.draft = false })
        editingActivityId = null; editingSnapshot = null; editingDirtySnapshot = false
        renderActivities()
      }
      current.localDirty = false
      clearValidationErrors(); renderSummary()
      $('saveMessage').textContent = updatingSubmittedPlan
        ? 'Los cambios quedaron guardados en Supabase y ya están disponibles para la DDT.'
        : status === 'ENVIADO' ? 'Plan enviado y guardado en Supabase. Ya aparece en Acceso Admin.' : 'Cambios guardados en Supabase. El plan sigue en preparación.'
      toast(updatingSubmittedPlan ? 'Cambios guardados en Supabase.' : status === 'ENVIADO' ? 'Plan enviado y registrado en Supabase.' : 'Cambios guardados en Supabase.')
      if (status === 'ENVIADO' && delegationSession) {
        try { await refreshSelectedPlanFromRemote() }
        catch (_) { delegationCanEdit = false; setDelegationControls() }
      }
      return true
    } catch (error) {
      if (error.sessionExpired) {
        $('saveMessage').textContent = error.message
        toast('La sesión venció; la actividad sigue en pantalla.')
        return false
      }
      if (status === 'ENVIADO' && delegationSession) {
        try {
          const latest = await getDelegationPlanRow()
          if (latest && matchesSavedPlan(latest, payload)) {
            const attemptedVersion = current.remoteUpdatedAt || ''
            const remoteVersionChanged = Boolean(attemptedVersion && latest.updated_at && latest.updated_at !== attemptedVersion)
            applyDelegationPlanRow(current, latest)
            renderPlan(); setDelegationControls()
            if (current.status === 'ENVIADO') {
              try { await refreshSelectedPlanFromRemote() }
              catch (_) { delegationCanEdit = false; setDelegationControls() }
              $('saveMessage').textContent = updatingSubmittedPlan
                ? 'Los cambios quedaron confirmados en Supabase y ya están disponibles para la DDT.'
                : 'El envío quedó confirmado en Supabase. El plan ya aparece en Acceso Admin.'
              toast(updatingSubmittedPlan ? 'Cambios confirmados en Supabase.' : 'Envío confirmado en Supabase.')
              return true
            }
            if (current.status === 'BORRADOR') {
              const permissionDenied = error.status === 401 || error.status === 403 || error.code === '42501'
              const periodName = periodLabel(submissionPeriod)
              if (permissionDenied) {
                $('saveMessage').textContent = `El borrador quedó guardado, pero Supabase rechazó el envío (${error.status || error.code}). La DDT debe revisar el acceso de ${current.delegation} para ${periodName}. No se envió.`
                toast('Supabase rechazó el envío; la DDT debe revisar el acceso.')
              } else if (remoteVersionChanged) {
                $('saveMessage').textContent = `El borrador quedó guardado, pero cambió mientras se enviaba. Se actualizó la versión de ${periodName}; revisá los datos y volvé a enviar.`
                toast('El borrador cambió; revisá los datos y reintentá.')
              } else {
                $('saveMessage').textContent = `El borrador quedó guardado, pero Supabase no aplicó el cambio a ENVIADO para ${periodName}. La DDT debe revisar la sesión y el permiso de envío de ${current.delegation}. No repitas el intento por ahora.`
                toast('El envío no se aplicó; la DDT debe revisar el acceso.')
              }
              return false
            }
          }
          if (!latest && !current.remoteId) {
            const permissionDenied = error.status === 401 || error.status === 403 || error.code === '42501'
            const periodName = periodLabel(submissionPeriod)
            const message = permissionDenied
              ? `Supabase rechazó la creación del plan (${error.status || error.code}) para ${current.delegation} en ${periodName}. La DDT debe revisar el acceso de envío. Tus datos siguen en pantalla; no cierres la página.`
              : `Supabase no creó el plan de ${current.delegation} para ${periodName}. Tus datos siguen en pantalla; mantené la página abierta y contactá a la DDT si persiste.`
            $('saveMessage').textContent = message
            toast(permissionDenied ? 'Supabase rechazó el envío; la DDT debe revisar el acceso.' : 'No se confirmó el envío; conservá la página abierta.')
            return false
          }
        } catch (_) { /* Si tampoco responde la consulta, no se afirma que el servidor haya guardado o enviado. */ }
        const message = updatingSubmittedPlan
          ? 'Supabase no confirmó si los cambios se guardaron. Tus datos siguen en pantalla; mantené la página abierta y verificá Acceso Admin antes de volver a intentar.'
          : 'Supabase no confirmó si el plan se guardó o se envió. Tus datos siguen en pantalla; mantené la página abierta y verificá Acceso Admin antes de repetir el envío.'
        $('saveMessage').textContent = message; toast(message)
        return false
      }
      const message = error.status === 409 ? 'Esta delegación ya tiene un plan registrado desde otro navegador. Contactá a la DDT para recuperar el acceso.' : `No se guardó en Supabase: ${error.message}. Los datos siguen en pantalla; mantené la página abierta y reintentá.`
      $('saveMessage').textContent = message; toast(message)
      return false
    } finally { submit.disabled = Boolean(delegationSession && !delegationCanEdit); submit.textContent = plan().status === 'ENVIADO' ? 'Guardar cambios' : submitText }
  }
  async function loadPlanForExcel(sourcePlan) {
    if (!configured) throw new Error('No hay conexión con Supabase para consultar el plan actualizado.')
    const delegatedViewActive = Boolean(delegationSession && $('adminView').hidden)
    if (delegatedViewActive) {
      if (selectedPlanPeriod === '2026-11') {
        const row = await api('/rest/v1/rpc/sat_my_november_plan', { method: 'POST', body: '{}' }, delegationSession.access_token)
        if (!row) throw new Error('No hay un plan de noviembre registrado.')
        return { ...row, period: '2026-11-01' }
      }
      const rows = await api(`/rest/v1/sat_monthly_plans?period=eq.${selectedPlanPeriod}-01&delegation=eq.${encodeURIComponent(delegationAccount.delegation)}&select=*`, {}, delegationSession.access_token)
      if (!rows.length) throw new Error('No hay un plan guardado para este mes.')
      return rows[0]
    }
    const delegationAccess = Boolean(!delegationSession && sourcePlan.remoteId && sourcePlan.editToken)
    const recordId = sourcePlan.remoteId || sourcePlan.id
    if (!recordId) throw new Error('El plan debe estar enviado a Supabase antes de descargarlo.')
    const adminSession = delegationAccess ? null : getAdminSession()
    if (!delegationAccess && !adminSession) throw new Error('La sesión administrativa expiró. Iniciá sesión nuevamente.')
    const exportTable = sourcePlan.legacy ? TABLE : sourcePlan.period ? 'sat_monthly_plans' : TABLE
    const rows = await api(`/rest/v1/${exportTable}?id=eq.${encodeURIComponent(recordId)}&select=*`, {}, adminSession?.accessToken || '', delegationAccess ? sourcePlan.editToken : '')
    if (!Array.isArray(rows) || rows.length !== 1) throw new Error('No se encontró el plan en Supabase con el acceso actual.')
    // Cada delegación es un único registro; activities contiene el arreglo completo sin paginación de filas.
    return { id: rows[0].id, period: rows[0].period || sourcePlan.period, delegation: rows[0].delegation, status: rows[0].status, activities: rows[0].activities || [] }
  }
  async function loadPlansForExcel() {
    if (!configured) throw new Error('No hay conexión con Supabase para consultar los planes enviados.')
    const adminSession = getAdminSession()
    if (!adminSession) throw new Error('La sesión administrativa expiró. Iniciá sesión nuevamente.')
    const endpoint = adminPeriod === '2026-11'
      ? `${TABLE}?status=eq.ENVIADO&select=*&order=delegation.asc`
      : `sat_monthly_plans?period=eq.${adminPeriod}-01&status=eq.ENVIADO&select=*&order=delegation.asc`
    const rows = await api(`/rest/v1/${endpoint}`, {}, adminSession.accessToken)
    if (!Array.isArray(rows) || !rows.length) throw new Error('No hay planes enviados disponibles para generar el Excel completo.')
    return rows.map(row => ({ ...row, period: row.period || `${adminPeriod}-01` }))
  }
  async function loadAllSubmittedPlans(token, period = adminPeriod) {
    const pageSize = 500
    const plans = []
    let offset = 0
    while (true) {
      const end = offset + pageSize - 1
      const endpoint = period === '2026-11'
        ? `${TABLE}?status=eq.ENVIADO&select=*&order=delegation.asc`
        : `sat_monthly_plans?period=eq.${period}-01&status=eq.ENVIADO&select=*&order=delegation.asc`
      const rows = await api(`/rest/v1/${endpoint}`, { headers: { 'Range-Unit': 'items', Range: `${offset}-${end}` } }, token)
      if (!Array.isArray(rows)) throw new Error('Supabase devolvió una respuesta inesperada al consultar los planes enviados.')
      if (rows.length > pageSize) throw new Error('Supabase no respetó el rango de consulta; se detuvo la carga para evitar registros repetidos.')
      plans.push(...rows)
      if (rows.length < pageSize) break
      offset += pageSize
    }
    return plans
  }
  async function loadDdtActivities(period = adminPeriod) {
    if (!configured) throw new Error('No hay conexión con Supabase para consultar el Plan DDT.')
    const session = getAdminSession()
    if (!session) throw new Error('La sesión administrativa expiró. Iniciá sesión nuevamente.')
    const plans = await loadAllSubmittedPlans(session.accessToken, period)
    const globalPlanActivities = plans.flatMap(row => (Array.isArray(row.activities) ? row.activities : [])
      .filter(activity => activity && !activity.draft && !isCancelled(activity) && isDateInPeriod(activity.date, period))
      .map(activity => ({ activity, delegation: row.delegation })))
    globalPlanActivities.sort((a, b) => String(a.activity.date || '').localeCompare(String(b.activity.date || '')) || String(a.activity.startTime || '').localeCompare(String(b.activity.startTime || '')) || String(a.delegation || '').localeCompare(String(b.delegation || ''), 'es', { sensitivity: 'base' }))
    const globalNumberByActivity = new Map(globalPlanActivities.map((entry, index) => [entry.activity, index + 1]))
    const seenIds = new Set()
    const activities = []
    plans.forEach(row => {
      if (row.status !== 'ENVIADO' || !Array.isArray(row.activities)) return
      row.activities.forEach(activity => {
        if (!activity || activity.draft || isCancelled(activity) || !isDateInPeriod(activity.date, period)) return
        if (String(activity.trainingProvider || '').trim() !== 'INTUR CENTRAL') return
        const activityId = activity.id == null ? '' : String(activity.id).trim()
        if (activityId && seenIds.has(activityId)) return
        if (activityId) seenIds.add(activityId)
        activities.push({ ...activity, globalNumber: globalNumberByActivity.get(activity), delegation: row.delegation, planStatus: row.status })
      })
    })
    return activities.sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.startTime || '').localeCompare(String(b.startTime || '')) || String(a.delegation || '').localeCompare(String(b.delegation || ''), 'es', { sensitivity: 'base' }))
  }
  function ddtDateLabel(value) {
    const [year, month, day] = String(value || '').split('-').map(Number)
    if (!year || !month || !day) return 'Fecha pendiente de confirmar'
    const date = new Date(year, month - 1, day)
    const weekday = new Intl.DateTimeFormat('es-NI', { weekday: 'long' }).format(date)
    const monthLabel = new Intl.DateTimeFormat('es-NI', { month: 'long' }).format(date)
    return `${weekday[0].toLocaleUpperCase('es-NI')}${weekday.slice(1)} ${day} de ${monthLabel} de ${year}`
  }
  function ddtTimeLabel(value) {
    return window.SATFormatTime12 ? window.SATFormatTime12(value) : String(value ?? '').trim()
  }
  function renderDdtActivities(activities) {
    ddtActivities = activities
    const root = $('ddtActivityGroups'); root.replaceChildren()
    const isEmpty = activities.length === 0
    $('ddtSummary').hidden = isEmpty
    $('ddtEmpty').hidden = !isEmpty
    $('ddtActivityTotal').textContent = activities.length.toLocaleString('es-NI')
    $('ddtParticipantTotal').textContent = activities.reduce((sum, activity) => sum + (Number(activity.projectedParticipants) > 0 ? Number(activity.projectedParticipants) : 0), 0).toLocaleString('es-NI')
    $('downloadDdtWord').disabled = isEmpty
    $('downloadDdtExcel').disabled = isEmpty
    const groups = new Map()
    activities.forEach(activity => { const list = groups.get(activity.date) || []; list.push(activity); groups.set(activity.date, list) })
    groups.forEach((items, date) => {
      const section = document.createElement('section'); section.className = 'ddt-date-group'
      const heading = document.createElement('div'); heading.className = 'ddt-date-heading'
      heading.append(text('h3', ddtDateLabel(date)), text('span', `${items.length} capacitación${items.length === 1 ? '' : 'es'}`))
      section.append(heading)
      items.forEach(activity => {
        const card = document.createElement('article'); card.className = 'ddt-activity-card'
        const cardHeading = document.createElement('div'); cardHeading.className = 'ddt-card-heading'
        cardHeading.append(text('h4', activity.topic || 'Pendiente de confirmar'), text('span', 'Enviado', 'admin-state sent'))
        const time = [activity.startTime, activity.endTime].filter(value => String(value || '').trim()).map(ddtTimeLabel).join(' – ') || 'Pendiente de confirmar'
        const projection = Number(activity.projectedParticipants) > 0 ? `${Number(activity.projectedParticipants).toLocaleString('es-NI')} personas` : 'Pendiente de confirmar'
        const fields = [
          ['Departamento', activity.delegation], ['Municipio', activity.municipality], ['Fecha y hora', `${ddtDateLabel(activity.date)} · ${time}`],
          ['Lugar', activity.location], ['Responsable', activity.responsible], ['Participan', activity.participatingInstitutions], ['Proyección', projection],
        ].filter(([name, value]) => name !== 'Municipio' || String(value || '').trim())
        const grid = document.createElement('div'); grid.className = 'ddt-activity-fields'
        fields.forEach(([name, value]) => grid.append(adminField(name, value || 'Pendiente de confirmar')))
        card.append(cardHeading, grid); section.append(card)
      })
      root.append(section)
    })
  }
  async function openPlanDdt() {
    if (!getAdminSession()) { toast('La sesión administrativa expiró. Iniciá sesión nuevamente.'); return }
    $('adminDashboard').hidden = true; $('planDdtView').hidden = false
    $('planDdtTitle').textContent = `Plan DDT — ${periodLabel(adminPeriod)}`
    $('ddtEmpty').textContent = `No hay capacitaciones asignadas a INTUR CENTRAL para ${periodLabel(adminPeriod).toLocaleLowerCase('es-NI')}.`
    ddtActivities = []
    $('ddtLoading').hidden = false; $('ddtError').hidden = true; $('ddtSummary').hidden = true; $('ddtEmpty').hidden = true
    $('ddtActivityGroups').replaceChildren(); $('downloadDdtWord').disabled = true; $('downloadDdtExcel').disabled = true
    try {
      renderDdtActivities(await loadDdtActivities(adminPeriod))
    } catch (error) {
      $('ddtError').textContent = error.message
      $('ddtError').hidden = false
    } finally { $('ddtLoading').hidden = true }
  }
  async function downloadDdtPlan(button, format) {
    const exporter = window.SATPlanExports?.[format === 'Excel' ? 'ddtExcel' : 'ddtWord']
    const period = adminPeriod
    const originalLabel = button.textContent
    try {
      button.disabled = true; button.textContent = 'Actualizando datos…'
      const latest = await loadDdtActivities(period)
      if (period !== adminPeriod) return
      renderDdtActivities(latest)
      if (!latest.length) { toast(`No hay capacitaciones asignadas a INTUR CENTRAL para ${periodLabel(period).toLocaleLowerCase('es-NI')}.`); return }
      if (!exporter) throw new Error(`No se pudo cargar el generador de ${format}. Actualizá la página e intentá nuevamente.`)
      button.disabled = true; button.textContent = `Generando ${format}…`
      await exporter(latest, period)
      toast(`Plan DDT de ${periodLabel(period).toLocaleLowerCase('es-NI')} descargado en ${format}.`)
    } catch (error) { toast(`No se pudo generar el Plan DDT en ${format}: ${error.message}`) }
    finally { button.textContent = originalLabel; button.disabled = ddtActivities.length === 0 }
  }
  async function exportPlan(format, sourcePlan, button) {
    const exporter = window.SATPlanExports?.[format]
    if (!exporter) { toast('No se pudo preparar la descarga. Actualizá la página e intentá nuevamente.'); return }
    const label = button?.textContent
      const delegatedViewActive = Boolean(delegationSession && $('adminView').hidden)
      const requiresSubmittedPlan = Boolean(delegatedViewActive && ['word', 'excel'].includes(format))
    let submissionConfirmed = !requiresSubmittedPlan
    try {
      if (button) { button.disabled = true; button.textContent = format === 'image' ? 'Generando imagen…' : 'Generando documento…' }
      let exportSource = ['word', 'excel', 'image'].includes(format) ? await loadPlanForExcel(sourcePlan) : format === 'excelComplete' ? await loadPlansForExcel() : sourcePlan
      if (requiresSubmittedPlan) {
        if (exportSource?.status !== 'ENVIADO') {
          $('downloadWord').disabled = true
          $('downloadExcel').disabled = true
          throw new Error('Las descargas estarán disponibles cuando envíes el plan a la DDT y el sistema confirme que fue recibido.')
        }
        submissionConfirmed = true
      }
      const period = `${delegatedViewActive ? selectedPlanPeriod : adminPeriod}-01`
      if (Array.isArray(exportSource)) exportSource = exportSource.map(row => ({ ...row, period: row.period || period }))
      else exportSource = { ...exportSource, period: exportSource.period || period }
      await exporter(exportSource); toast(`Plan mensual en ${format === 'word' ? 'Word' : format === 'image' ? 'imagen PNG' : 'Excel'} generado.`)
    }
    catch (error) { toast(`No se pudo generar el documento: ${error.message}`) }
    finally { if (button) setTimeout(() => { button.disabled = requiresSubmittedPlan ? !submissionConfirmed : false; button.textContent = label }, 350) }
  }
  function exportForSatCentral(button) {
    const plans = adminRows.filter(row => row.status === 'ENVIADO')
    const activities = plans.flatMap(row => (row.activities || []).filter(activity => !activity.draft && !isCancelled(activity)).map(activity => ({
      sourceId: activity.id, delegation: row.delegation, topic: String(activity.topic || '').trim(), activityType: activity.activityType || 'Capacitación',
      date: activity.date || '', time: activity.startTime || '', municipality: activity.municipality || '', location: activity.location || '',
      responsible: activity.responsible || '', institution: activity.participatingInstitutions || '', modality: activity.modality || 'Presencial',
      trainingProvider: activity.trainingProvider === 'INTUR CENTRAL' ? 'DDT (INTUR)' : (activity.trainingProvider || ''),
      ddtFacilitator: activity.ddtFacilitator || '', projectedParticipants: Number(activity.projectedParticipants) || 0,
      observations: [activity.observations || '', activity.additionalDates ? `Fechas adicionales: ${activity.additionalDates}` : ''].filter(Boolean).join(' · '),
    })))
    const payload = { format: 'sat-intur-monthly-plan', version: 1, source: 'SAT Plan Capacitaciones', period: adminPeriod, exportedAt: now(), activities }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }), url = URL.createObjectURL(blob), link = document.createElement('a')
    link.href = url; link.download = `SAT_Plan_Capacitaciones_${adminPeriod.replace('-', '_')}.json`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000)
    toast(`${activities.length} capacitaciones listas para importar en SAT Central.`)
  }
  async function adminLogin(event) {
    event.preventDefault(); $('adminError').textContent = ''
    if (!configured) { $('adminError').textContent = 'Primero debe configurarse la conexión con Supabase.'; return }
    if ($('adminUsername').value.trim().toUpperCase() !== String(CONFIG.adminUsername || '').toUpperCase()) { $('adminError').textContent = 'Usuario o contraseña incorrectos.'; return }
    try {
      const session = await api('/auth/v1/token?grant_type=password', { method: 'POST', body: JSON.stringify({ email: CONFIG.adminEmail, password: $('adminPassword').value }) })
      sessionStorage.setItem(ADMIN_SESSION_KEY, JSON.stringify({ accessToken: session.access_token, expiresAt: Date.now() + (session.expires_in * 1000) }))
      $('adminPassword').value = ''; $('adminDialog').close(); await showAdmin(session.access_token)
    } catch (_) { $('adminError').textContent = 'Usuario o contraseña incorrectos.' }
  }
  function getAdminSession() { try { const value = JSON.parse(sessionStorage.getItem(ADMIN_SESSION_KEY) || 'null'); return value && value.expiresAt > Date.now() ? value : null } catch (_) { return null } }
  function setupDelegationAccess() {
    const login = $('satDelegationLogin'), change = $('satPasswordChange')
    const message = $('satAccessMessage')
    const logout = $('satDelegationLogout'), changeButton = $('satChangePassword')
    const sessionActions = $('satDelegationSessionActions')
    let session = null
    setOptions($('satDelegationName'), DELEGATIONS, '')
    $('satDelegationName').insertBefore(new Option('Seleccioná tu delegación', ''), $('satDelegationName').firstChild)
    $('satDelegationName').value = ''
    $('satPasswordVisibility').onclick = () => {
      const password = $('satDelegationPassword')
      const visible = password.type === 'password'
      password.type = visible ? 'text' : 'password'
      $('satPasswordVisibility').textContent = visible ? 'Ocultar' : 'Mostrar'
      $('satPasswordVisibility').setAttribute('aria-label', visible ? 'Ocultar contraseña' : 'Mostrar contraseña')
      $('satPasswordVisibility').setAttribute('aria-pressed', String(visible))
    }
    const rpc = (name, token, body = {}) => api('/rest/v1/rpc/' + name, {
      method: 'POST', body: JSON.stringify(body)
    }, token)
    function showForcedPasswordChange(account) {
      clearSatReport()
      participantRoster?.reset()
      delegationAccount = account
      delegationSession = session
      $('headerDelegationName').textContent = displayDelegationName(account.delegation)
      login.hidden = true
      change.hidden = false
      changeButton.hidden = true
      $('satDelegationAccess').append(logout)
      logout.hidden = false
      sessionActions.hidden = true
      message.textContent = 'Cambiá la contraseña temporal para continuar.'
    }
    async function showAccount() {
      participantRoster?.reset()
      const [account] = await rpc('sat_my_account', session.access_token)
      if (!account) throw new Error('Acceso de delegación deshabilitado.')
      delegationAccount = account
      delegationSession = session
      login.hidden = true
      logout.hidden = false
      change.hidden = !account.must_change_password
      changeButton.hidden = account.must_change_password
      if (account.must_change_password) {
        showForcedPasswordChange(account)
        return
      }
      message.textContent = account.delegation
      $('satDelegationAccess').hidden = true
      $('delegateView').hidden = false
      $('satReportsLink').hidden = false
      participantRoster?.updateAccess()
      sessionActions.append(changeButton, logout)
      sessionActions.hidden = false
      $('region').value = regionFor(account.delegation)
      $('delegation').value = account.delegation
      store.selectedDelegation = account.delegation
      $('selectedPeriodLabel').hidden = true
      selectedPlanPeriod = $('delegationPeriod').value || '2026-11'
      const legacyPlan = legacyStoreLoaded ? clone(plan()) : null
      await refreshSelectedPlanFromRemote()
      await syncLegacyPlanToSupabase(legacyPlan)
      setDelegationControls()
      showDelegationStep(1, false)
    }
    login.onsubmit = async event => {
      event.preventDefault()
      const password = $('satDelegationPassword')
      const submit = login.querySelector('button[type="submit"]')
      const user = $('satDelegationName').value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replaceAll(' ', '-')
      message.textContent = ''
      password.removeAttribute('aria-invalid')
      submit.disabled = true
      submit.textContent = 'Ingresando…'
      try {
        session = await api('/auth/v1/token?grant_type=password', {
          method: 'POST', body: JSON.stringify({ email: user + '@delegaciones.intur.local', password: password.value })
        })
        const [account] = await rpc('sat_my_account', session.access_token)
        if (account?.must_change_password) {
          showForcedPasswordChange(account)
        } else await showAccount()
      } catch (error) { message.textContent = error.message; password.setAttribute('aria-invalid', 'true') }
      finally { password.value = ''; submit.disabled = false; submit.textContent = 'Ingresar' }
    }
    changeButton.onclick = () => {
      $('satDelegationAccess').append(changeButton, logout)
      sessionActions.hidden = true
      $('satDelegationAccess').hidden = false
      $('delegateView').hidden = true
      login.hidden = true
      change.hidden = false
    }
    change.onsubmit = async event => {
      event.preventDefault()
      const password = $('satNewPassword')
      try {
        await api('/auth/v1/user', { method: 'PUT', body: JSON.stringify({ password: password.value }) }, session.access_token)
        await rpc('sat_complete_password_change', session.access_token)
        await showAccount()
      } catch (error) { message.textContent = error.message }
      finally { password.value = '' }
    }
    logout.onclick = async () => {
      const token = session?.access_token
      session = null
      clearSatReport()
      participantRoster?.reset()
      delegationSession = null; delegationAccount = null; selectedPlanPeriod = '2026-11'; delegationCanEdit = false
      $('delegationPeriod').value = selectedPlanPeriod
      $('selectedPeriodLabel').hidden = false
      showDelegationStep(1, false)
      change.hidden = logout.hidden = changeButton.hidden = true
      sessionActions.append(changeButton, logout)
      sessionActions.hidden = true
      login.hidden = false
      $('satDelegationAccess').hidden = false
      $('delegateView').hidden = true
      $('headerDelegationName').textContent = 'Sin sesión'
      message.textContent = ''
      if (token) try { await api('/auth/v1/logout', { method: 'POST' }, token) }
      catch (error) { message.textContent = error.message }
    }
    function showTemporaryPasswords(credentials) {
      const dialog = $('satPasswordRevealDialog'), root = $('satPasswordRevealList')
      const entries = credentials.filter(item => item?.temporaryPassword)
      if (!entries.length) return
      root.replaceChildren(...entries.map(item => {
        const row = text('div', '', 'sat-password-reveal-row')
        row.append(text('strong', displayDelegationName(item.delegation)))
        const value = text('code', item.temporaryPassword)
        const copy = adminButton('Copiar contraseña', async () => {
          try { await navigator.clipboard.writeText(item.temporaryPassword); copy.textContent = 'Copiada' }
          catch (_) { copy.textContent = 'No se pudo copiar'; toast('Seleccioná la clave y copiala manualmente antes de cerrar.') }
        }, 'button secondary')
        row.append(value, copy)
        return row
      }))
      if (credentials.length === 1) $('satPasswordRevealTitle').textContent = `Guardá la contraseña de ${displayDelegationName(entries[0].delegation)} ahora`
      else $('satPasswordRevealTitle').textContent = `Guardá las ${entries.length} contraseñas temporales ahora`
      dialog.showModal()
    }
    function renderPasswordHistory(rows) {
      const root = $('satPasswordHistoryList')
      if (!rows.length) { root.textContent = 'Todavía no hay restablecimientos registrados.'; return }
      const list = document.createElement('div'); list.className = 'password-history-list'
      rows.forEach(row => {
        const entry = document.createElement('div'); entry.className = 'password-history-row'
        entry.append(
          text('strong', displayDelegationName(row.delegation)),
          text('span', formatDateTime(row.created_at)),
          text('span', row.admin_email || 'Administrador'),
          text('span', row.outcome === 'EXITOSO' ? 'Completado' : row.outcome === 'FALLIDO' ? 'No completado' : 'En curso', `password-history-outcome ${String(row.outcome || '').toLowerCase()}`)
        )
        list.append(entry)
      })
      root.replaceChildren(list)
    }
    async function loadPasswordHistory(admin) {
      const root = $('satPasswordHistoryList')
      root.textContent = 'Cargando historial…'
      try {
        const delegation = $('satPasswordHistoryFilter').value || null
        const rows = await rpc('sat_admin_password_reset_history', admin.accessToken, { p_delegation: delegation })
        renderPasswordHistory(rows.filter(row => DELEGATIONS.includes(row.delegation)))
      } catch (error) {
        root.textContent = error.status === 404
          ? 'El historial seguro todavía no está disponible. Actualizá la aplicación después de habilitar el registro en Supabase.'
          : `No se pudo cargar el historial: ${error.message}`
      }
    }
    const refreshSatAccounts = async () => {
      const admin = getAdminSession()
      if (!admin) return
      $('satAccounts').hidden = false
      const accounts = $('satAccountsList'), status = $('satAccountsMessage')
      accounts.replaceChildren()
      status.textContent = ''
      try {
        const rows = (await rpc('sat_admin_accounts', admin.accessToken)).filter(row => DELEGATIONS.includes(row.delegation))
        const filter = $('satPasswordHistoryFilter')
        const selectedFilter = filter.value
        filter.replaceChildren(new Option('Todas', ''), ...rows.map(row => new Option(displayDelegationName(row.delegation), row.delegation)))
        filter.value = rows.some(row => row.delegation === selectedFilter) ? selectedFilter : ''
        for (const row of rows) {
          const accountLabel = displayDelegationName(row.delegation)
          const line = text('div', `Usuario: ${accountLabel} · ${row.enabled ? 'Habilitada' : 'Deshabilitada'} · Último acceso: ${formatDateTime(row.last_sign_in_at)}`, 'sat-account-row')
          line.append(adminButton(row.provisioned ? 'Restablecer contraseña' : 'Crear cuenta', async event => {
            const button = event.currentTarget
            button.disabled = true
            try {
              if (row.provisioned && !window.confirm('Se cambiará la clave actual por una temporal nueva y la delegación deberá crear otra al ingresar. ¿Restablecer la contraseña de ' + row.delegation + '?')) { button.disabled = false; return }
              const result = await api('/functions/v1/sat-accounts', {
                method: 'POST', body: JSON.stringify({ delegation: row.delegation, action: row.provisioned ? 'reset' : 'create' })
              }, admin.accessToken)
              if (result.verified !== true) throw new Error('La cuenta no confirmó las pruebas de acceso.')
              await refreshSatAccounts()
              if (row.provisioned) await loadPasswordHistory(getAdminSession())
              status.textContent = `${displayDelegationName(result.delegation)} · ${row.provisioned ? 'Contraseña restablecida' : 'Cuenta creada'}. Guardá la clave temporal ahora; no quedará guardada en el SAT.${result.auditPending ? ' El registro del historial está pendiente de confirmación.' : ''}`
              showTemporaryPasswords([result])
            } catch (error) {
              status.textContent = error.message
              button.disabled = false
            }
          }))
          if (row.provisioned && !row.enabled) line.append(adminButton('Habilitar', async () => {
            try {
              await rpc('sat_admin_enable_account', admin.accessToken, { target: row.delegation, active: true })
              await refreshSatAccounts()
            } catch (error) { status.textContent = error.message }
          }))
          accounts.append(line)
        }
      } catch (error) { status.textContent = error.message }
      await loadPasswordHistory(admin)
    }
    $('satAccountsLink').onclick = refreshSatAccounts
    $('satPasswordHistoryFilter').onchange = async () => {
      const admin = getAdminSession()
      if (admin) await loadPasswordHistory(admin)
    }
    const passwordRevealDialog = $('satPasswordRevealDialog')
    const clearReveal = () => $('satPasswordRevealList').replaceChildren()
    passwordRevealDialog.addEventListener('close', clearReveal)
    $('satPasswordRevealClose').onclick = () => passwordRevealDialog.close()
    $('satPasswordRevealDone').onclick = () => passwordRevealDialog.close()
  }
  function setupDelegationPeriodPicker() {
    const picker = $('delegationPeriodPicker')
    const toggle = $('delegationPeriodToggle')
    const panel = $('delegationPeriodPanel')
    let browseYear = 2026
    let loading = false
    const selected = () => selectedPlanPeriod.split('-').map(Number)
    const render = () => {
      const [year, month] = selected()
      $('delegationPeriodText').textContent = periodLabel(selectedPlanPeriod)
      $('delegationPeriodPanelTitle').textContent = String(browseYear)
      $('delegationYearPrev').disabled = loading || browseYear <= 1
      $('delegationYearNext').disabled = loading || browseYear >= 9999
      $('delegationPeriodPrev').disabled = loading || (year === 1 && month === 1)
      $('delegationPeriodNext').disabled = loading || (year === 9999 && month === 12)
      $('delegationPeriodToday').disabled = loading
      $('delegationMonths').replaceChildren(...periodMonths.map((name, index) => {
        const button = document.createElement('button')
        button.type = 'button'
        button.className = 'delegate-month-choice'
        button.textContent = name
        button.disabled = loading
        button.setAttribute('aria-pressed', String(browseYear === year && index + 1 === month))
        button.onclick = () => void choose(browseYear, index + 1)
        return button
      }))
    }
    const close = () => { panel.hidden = true; toggle.setAttribute('aria-expanded', 'false') }
    async function choose(year, month) {
      if (loading || year < 1 || year > 9999 || month < 1 || month > 12) return
      const nextPeriod = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`
      const changed = nextPeriod !== selectedPlanPeriod
      browseYear = year
      if (!changed) { render(); close(); toggle.focus(); return }
      selectedPlanPeriod = nextPeriod
      $('delegationPeriod').value = selectedPlanPeriod
      $('selectedPeriodLabel').textContent = `▣  ${periodLabel(selectedPlanPeriod)}`
      editingActivityId = null; editingSnapshot = null; editingDirtySnapshot = false
      showDelegationStep(1, false)
      ensureSelectedPlan()
      renderPlan()
      render(); close(); toggle.focus()
      if (!delegationSession) return
      loading = true; render()
      $('saveMessage').textContent = `Buscando el plan de ${periodLabel(selectedPlanPeriod)}. Los demás meses se conservan por separado.`
      try {
        await refreshSelectedPlanFromRemote()
        setDelegationControls()
        $('saveMessage').textContent = plan().remoteId ? 'Se abrió el plan guardado de este mes.' : 'Este mes todavía no tiene un plan guardado. Podés empezar uno nuevo.'
      } catch (error) {
        $('saveMessage').textContent = `No se pudo cargar este mes: ${error.message}. Los demás meses siguen guardados.`
      } finally { loading = false; render() }
    }
    const stepMonth = offset => {
      const [year, month] = selected()
      const monthIndex = (year - 1) * 12 + month - 1 + offset
      void choose(Math.floor(monthIndex / 12) + 1, monthIndex % 12 + 1)
    }
    $('delegationPeriodPrev').onclick = () => stepMonth(-1)
    $('delegationPeriodNext').onclick = () => stepMonth(1)
    $('delegationYearPrev').onclick = () => { if (browseYear > 1) { browseYear -= 1; render() } }
    $('delegationYearNext').onclick = () => { if (browseYear < 9999) { browseYear += 1; render() } }
    $('delegationPeriodToday').onclick = () => { const today = new Date(); void choose(today.getFullYear(), today.getMonth() + 1) }
    toggle.onclick = () => {
      if (!panel.hidden) { close(); return }
      browseYear = selected()[0]; render(); panel.hidden = false; toggle.setAttribute('aria-expanded', 'true')
    }
    picker.addEventListener('keydown', event => { if (event.key === 'Escape' && !panel.hidden) { close(); toggle.focus() } })
    document.addEventListener('click', event => { if (!picker.contains(event.target)) close() })
    $('delegationPeriod').value = selectedPlanPeriod
    render()
  }
  function setupAdminPeriodPicker() {
    const picker = $('adminPeriodPicker'), toggle = $('periodToggle'), panel = $('periodPanel')
    let browseYear = 2026
    const selected = () => adminPeriod.split('-').map(Number)
    const render = () => {
      const [year, month] = selected()
      $('periodMonth').textContent = periodMonths[month - 1]
      $('periodYear').textContent = year
      $('periodBrowseYear').textContent = browseYear
      $('periodYearPrev').disabled = browseYear <= 1
      $('periodYearNext').disabled = browseYear >= 9999
      $('periodPrev').disabled = year === 1 && month === 1
      $('periodNext').disabled = year === 9999 && month === 12
      $('periodMonths').replaceChildren(...periodMonths.map((name, index) => {
        const button = adminButton(name, () => choose(browseYear, index + 1), '')
        button.setAttribute('aria-pressed', String(browseYear === year && index + 1 === month))
        return button
      }))
    }
    const close = () => { panel.hidden = true; toggle.setAttribute('aria-expanded', 'false') }
    function choose(year, month) {
      setAdminPeriod(String(year).padStart(4, '0') + '-' + String(month).padStart(2, '0'))
      browseYear = year
      render()
      if (!panel.hidden) { close(); toggle.focus() }
      const session = getAdminSession()
      if (session) void showAdmin(session.accessToken)
    }
    const step = offset => {
      const [year, month] = selected()
      const index = year * 12 + month - 1 + offset
      choose(Math.floor(index / 12), index % 12 + 1)
    }
    $('periodPrev').onclick = () => step(-1)
    $('periodNext').onclick = () => step(1)
    $('periodYearPrev').onclick = () => { browseYear--; render() }
    $('periodYearNext').onclick = () => { browseYear++; render() }
    toggle.onclick = () => {
      if (!panel.hidden) { close(); return }
      browseYear = selected()[0]; render()
      panel.hidden = false; toggle.setAttribute('aria-expanded', 'true')
    }
    picker.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !panel.hidden) { close(); toggle.focus() }
    })
    document.addEventListener('click', event => { if (!picker.contains(event.target)) close() })
    render()
  }
  function requestAdminMonthReset() {
    const session = getAdminSession()
    if (!session) { toast('Iniciá sesión como administrador para reiniciar un mes.'); return }
    const month = periodLabel(adminPeriod)
    const monthLower = month.toLocaleLowerCase('es-NI')
    $('adminResetMonthTitle').textContent = `¿Reiniciar ${month}?`
    $('adminResetMonthSummary').textContent = `Esta acción borrará todo lo que se ingresó durante el mes de ${monthLower} en las 17 delegaciones: planes, capacitaciones y cancelaciones. No afecta otros meses y no se puede deshacer.`
    $('confirmAdminResetMonth').textContent = `Sí, reiniciar ${monthLower}`
    $('adminResetMonthDialog').showModal()
  }
  async function confirmAdminMonthReset() {
    const session = getAdminSession()
    const dialog = $('adminResetMonthDialog')
    const button = $('confirmAdminResetMonth')
    if (!session) { dialog.close(); toast('La sesión administrativa expiró. Iniciá sesión de nuevo.'); return }
    const period = adminPeriod
    const monthLower = periodLabel(period).toLocaleLowerCase('es-NI')
    button.disabled = true
    button.textContent = `Reiniciando ${monthLower}…`
    try {
      const result = await api('/rest/v1/rpc/sat_admin_reset_month', {
        method: 'POST',
        body: JSON.stringify({ target_period: `${period}-01` })
      }, session.accessToken)
      for (const key of Object.keys(store.plans)) {
        if ((period === '2026-11' && DELEGATIONS.includes(key)) || key.endsWith(`|${period}`)) delete store.plans[key]
      }
      dialog.close()
      await showAdmin(session.accessToken)
      toast(`Se reinició ${monthLower}. Se eliminaron ${Number(result?.plans_deleted || 0)} registros.`)
    } catch (error) {
      toast(`No se pudo reiniciar ${monthLower}: ${error.message}`)
    } finally {
      button.disabled = false
      button.textContent = `Sí, reiniciar ${monthLower}`
    }
  }

  async function showAdmin(token) {
    clearSatReport()
    participantRoster?.reset()
    $('headerDelegationName').textContent = 'Consola DDT'
    $('selectedPeriodLabel').hidden = false
    $('satAccountsLink').hidden = false
    $('satDelegationAccess').hidden = true
    $('delegateView').hidden = true; $('adminView').hidden = false
    const period = adminPeriod
    const legacy = period === '2026-11'
    $('adminPeriodHeading').textContent = 'Seguimiento del Plan de ' + $('periodMonth').textContent + ' ' + $('periodYear').textContent
    $('adminDownloadComplete').textContent = `▣ Descargar plan completo ${periodLabel(period).toLocaleLowerCase('es-NI')}`
    $('adminDownloadExcelComplete').textContent = `▦ Descargar Excel completo ${periodLabel(period).toLocaleLowerCase('es-NI')}`
    const cancelledMonth = $('cancelledMonth')
    const previousCancelledMonth = cancelledMonth.value
    cancelledMonth.replaceChildren(new Option('Todo el período', ''), new Option(periodLabel(period), period))
    cancelledMonth.value = previousCancelledMonth === period ? period : ''
    const endpoint = legacy ? TABLE + '?select=*' : 'sat_monthly_plans?period=eq.' + period + '-01&select=*'
    const request = ++adminRequest
    adminRows = []
    renderAdmin()
    renderCancelledReport()
    try {
      const rows = await api('/rest/v1/' + endpoint + '&order=updated_at.desc', {}, token)
      if (request !== adminRequest || !getAdminSession()) return
      adminRows = rows.map(row => ({ ...row, period: row.period || `${period}-01`, legacy }))
      adminRows.forEach(row => (row.activities || []).forEach(normalizeActivityProvider))
      renderAdmin()
      renderCancelledReport()
    } catch (error) {
      if (request === adminRequest) toast('No se pudo abrir el informe: ' + error.message)
    }
  }
  function text(tag, value, className = '') { const node = document.createElement(tag); node.textContent = value; if (className) node.className = className; return node }
  const ADMIN_FIELDS = [
    ['activityType', 'Tipo', 'select', ACTIVITY_TYPES], ['topic', 'Tema de capacitación', 'text'],
    ['date', 'Fecha principal', 'date'], ['additionalDates', 'Fechas adicionales', 'text'],
    ['startTime', 'Hora inicio', 'time'], ['endTime', 'Hora final', 'time'],
    ['municipality', 'Municipio', 'text'], ['location', 'Lugar', 'text'],
    ['modality', 'Modalidad', 'select', MODALITIES], ['trainingProvider', 'Institución que imparte', 'select', PROVIDERS],
    ['participatingInstitutions', 'Instituciones participantes', 'text'], ['responsible', 'Responsable', 'text'],
    ['ddtFacilitator', 'Facilitador/a INTUR CENTRAL', 'text'], ['projectedParticipants', 'Proyección de participantes', 'number'],
    ['observations', 'Observaciones', 'textarea']
  ]
  function adminButton(labelText, action, className = 'button ghost') {
    const button = document.createElement('button'); button.type = 'button'; button.className = className; button.textContent = labelText; button.onclick = action; return button
  }
  function adminField(name, value) {
    const cell = document.createElement('div'); cell.className = 'admin-data-field'
    cell.append(text('small', name), text('b', String(value ?? '').trim() || '—')); return cell
  }
  async function saveAdminRow(row, updates, description) {
    const session = getAdminSession()
    if (!session) { toast('La sesión expiró. Iniciá sesión nuevamente.'); return false }
    try {
      // Control de concurrencia: no sobrescribir un plan modificado por la delegación u otro administrador.
      const endpoint = `/rest/v1/${row.legacy ? TABLE : row.period ? 'sat_monthly_plans' : TABLE}?id=eq.${encodeURIComponent(row.id)}&updated_at=eq.${encodeURIComponent(row.updated_at)}&select=*`
      const result = await api(endpoint, { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify(updates) }, session.accessToken)
      if (!result?.length) { toast('No se guardó: el registro cambió desde que lo abriste. Presioná Actualizar antes de editar.'); return false }
      Object.assign(row, result[0]); toast(description); renderAdmin(row.id); return true
    } catch (error) { toast(`No se pudo guardar: ${error.message}`); return false }
  }
  async function moveAdminActivity(row, activity, draft, targetPeriod) {
    const session = getAdminSession()
    if (!session) { toast('La sesión administrativa expiró. Iniciá sesión nuevamente.'); return false }
    try {
      const destinationTable = targetPeriod === '2026-11' ? TABLE : 'sat_monthly_plans'
      const destinationPeriod = targetPeriod === '2026-11' ? '' : `&period=eq.${targetPeriod}-01`
      const destinationRows = await api(
        `/rest/v1/${destinationTable}?delegation=eq.${encodeURIComponent(row.delegation)}${destinationPeriod}&select=id,updated_at,status`,
        {}, session.accessToken
      )
      if (!Array.isArray(destinationRows) || destinationRows.length > 1) {
        throw new Error('No se pudo determinar si existe el plan destino. Actualizá la vista e intentá de nuevo.')
      }
      const destination = destinationRows[0] || null
      const destinationNote = destination
        ? `El plan destino ya existe y conservará su estado (${destination.status}).`
        : 'Se creará un plan destino en estado BORRADOR, listo para completar por la delegación.'
      const question = `¿Mover «${draft.topic || activity.topic || 'Capacitación'}» de ${periodLabel(row.period || adminPeriod)} a ${periodLabel(targetPeriod)} con fecha principal ${draft.date}?\n\n${destinationNote}\nSe conservarán el estado de la capacitación, sus demás campos y las otras actividades de ambos planes.`
      if (!window.confirm(question)) return false

      const activityPatch = Object.fromEntries(ADMIN_FIELDS.map(([key]) => [key, draft[key] ?? null]))
      const result = await api('/rest/v1/rpc/sat_admin_move_activity', {
        method: 'POST',
        body: JSON.stringify({
          p_source_period: `${String(row.period || `${adminPeriod}-01`).slice(0, 7)}-01`,
          p_destination_period: `${targetPeriod}-01`,
          p_delegation: row.delegation,
          p_activity_id: String(activity.id),
          p_expected_source_updated_at: row.updated_at,
          p_expected_destination_updated_at: destination?.updated_at || null,
          p_activity_patch: activityPatch
        })
      }, session.accessToken)
      setAdminPeriod(targetPeriod)
      toast(result?.destination_created
        ? `Capacitación movida a ${periodLabel(targetPeriod)}. Se creó un plan BORRADOR para ${row.delegation}.`
        : `Capacitación movida a ${periodLabel(targetPeriod)}. El plan destino conservó su estado.`)
      return true
    } catch (error) {
      const conflict = error.code === '40001' || error.status === 409
      toast(conflict
        ? `No se movió la capacitación porque cambió uno de los planes. Actualizá la vista y volvé a intentarlo. (${error.message})`
        : `No se pudo cambiar de mes: ${error.message}`)
      return false
    }
  }
  function isCentralTraining(activity) { return String(activity?.trainingProvider || '').trim().toUpperCase() === 'INTUR CENTRAL' }
  function facilitatorKey(value) {
    return String(value || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim()
      .replace(/\s+/g, ' ')
      .replace(/^cra\.?\s+/i, '')
      .toLocaleLowerCase('es-NI')
  }
  function assignmentSelect(value) {
    const select = document.createElement('select')
    select.append(new Option('Sin asignar', ''), ...DDT_FACILITATORS.map(person => new Option(person, person)))
    const canonical = DDT_FACILITATORS.find(person => facilitatorKey(person) === facilitatorKey(value)) || value || ''
    if (canonical && !DDT_FACILITATORS.includes(canonical)) select.add(new Option(canonical, canonical))
    select.value = canonical
    return select
  }
  function renderAssignments() {
    const root = $('assignmentList'); root.replaceChildren()
    const period = adminPeriod
    const [year, month] = period.split('-').map(Number)
    const monthDays = new Date(year, month, 0).getDate()
    const assignments = adminRows.flatMap(row => (row.activities || []).map((activity, index) => ({ row, activity, index })).filter(({ activity }) => isCentralTraining(activity) && !isCancelled(activity)))
    if (!assignments.length) {
      root.append(text('div', 'Aún no hay capacitaciones registradas con “INTUR CENTRAL” como institución que imparte.', 'assignment-empty'))
      return
    }
    const heading = document.createElement('div'); heading.className = 'assignment-calendar-heading'
    heading.append(text('strong', periodLabel(period)), text('small', `${assignments.length} capacitación${assignments.length === 1 ? '' : 'es'} de INTUR CENTRAL por asignar o revisar.`))
    const share = adminButton('Copiar enlace de consulta', async () => {
      const session = getAdminSession()
      if (!session) { toast('Iniciá sesión como administrador para generar el enlace.'); return }
      share.disabled = true
      try {
        const token = await api('/rest/v1/rpc/sat_ddt_calendar_issue', { method: 'POST', body: JSON.stringify({ p_period: period + '-01' }) }, session.accessToken)
        if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('No se recibió un enlace válido.')
        const url = new URL('calendario-ddt.html', location.href)
        url.hash = token
        try {
          await navigator.clipboard.writeText(url.href)
          toast('Enlace de ' + periodLabel(period) + ' copiado. Solo permite consultar.')
        } catch (_) {
          window.prompt('Copiá el enlace de consulta de ' + periodLabel(period) + ':', url.href)
        }
      } catch (_) {
        toast('No se pudo generar el enlace de consulta. Revisá la conexión o volvé a iniciar sesión.')
      } finally { share.disabled = false }
    }, 'button secondary')
    heading.append(share)
    const inPeriod = entry => isDateInPeriod(entry.activity.date, period)
    const assignedCount = Object.fromEntries(DDT_FACILITATORS.map(person => [facilitatorKey(person), 0]))
    assignments.filter(inPeriod).forEach(entry => {
      const key = facilitatorKey(entry.activity.ddtFacilitator)
      if (Object.prototype.hasOwnProperty.call(assignedCount, key)) assignedCount[key] += 1
    })
    const counter = document.createElement('section'); counter.className = 'assignment-counter'; counter.setAttribute('aria-label', 'Capacitaciones asignadas por facilitador DDT')
    DDT_FACILITATORS.forEach(person => {
      const badge = document.createElement('div'); badge.className = 'assignment-counter-item'
      const count = assignedCount[facilitatorKey(person)] || 0
      badge.append(text('span', person), text('strong', `${count} capacitación${count === 1 ? '' : 'es'}`))
      counter.append(badge)
    })
    const calendar = document.createElement('section'); calendar.className = 'assignment-calendar'; calendar.setAttribute('aria-label', `Calendario de asignación DDT de ${periodLabel(period)}`)
    ;['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'].forEach(day => calendar.append(text('div', day, 'assignment-weekday')))
    const byDate = new Map(), withoutDate = []
    assignments.forEach(entry => {
      if (inPeriod(entry)) {
        const entries = byDate.get(entry.activity.date) || []; entries.push(entry); byDate.set(entry.activity.date, entries)
      } else withoutDate.push(entry)
    })
    for (let blank = 0; blank < new Date(year, month - 1, 1).getDay(); blank += 1) {
      const emptyCell = document.createElement('div'); emptyCell.className = 'assignment-day assignment-day-empty'; emptyCell.setAttribute('aria-hidden', 'true'); calendar.append(emptyCell)
    }
    for (let day = 1; day <= monthDays; day += 1) {
      const key = `${period}-${String(day).padStart(2, '0')}`
      const cell = document.createElement('div'); cell.className = 'assignment-day'
      cell.append(text('span', String(day), 'assignment-day-number'))
      ;(byDate.get(key) || []).forEach(entry => cell.append(assignmentCard(entry)))
      calendar.append(cell)
    }
    root.append(heading, counter, calendar)
    if (withoutDate.length) {
      const pending = document.createElement('section'); pending.className = 'assignment-pending'
      pending.append(text('strong', `Capacitaciones sin fecha válida de ${periodLabel(period).toLocaleLowerCase('es-NI')}`))
      withoutDate.forEach(entry => pending.append(assignmentCard(entry)))
      root.append(pending)
    }
  }
  function assignmentCard({ row, activity, index }) {
    const card = document.createElement('article'); card.className = 'assignment-card'
    const heading = document.createElement('div'); heading.className = 'assignment-heading'
    const startTime = String(activity.startTime || '').trim()
    heading.append(text('strong', activity.topic || 'Capacitación sin tema'), text('small', `${row.delegation}${activity.municipality ? ` · ${activity.municipality}` : ''}${startTime ? ` · ${formatActivityTime(startTime)}` : ''}`))
    const selector = assignmentSelect(activity.ddtFacilitator)
    const save = adminButton(activity.ddtFacilitator ? 'Actualizar' : 'Asignar', async () => {
      const activities = clone(row.activities); activities[index] = { ...activities[index], ddtFacilitator: selector.value }
      save.disabled = true
      const assigned = selector.value ? `Asignación guardada: ${selector.value}.` : 'Asignación retirada.'
      const saved = await saveAdminRow(row, { activities }, assigned)
      if (saved) renderAssignments(); else save.disabled = false
    }, 'button secondary')
    const controls = document.createElement('div'); controls.className = 'assignment-controls'
    controls.append(label('Facilitador/a DDT', selector), save)
    card.append(heading, controls); return card
  }
  function openAssignmentDialog() { renderAssignments(); $('assignmentDialog').showModal() }
  function openCancellation(sourcePlan, item, mode) {
    if (mode === 'delegate' && !sourcePlan.remoteId) { toast('Enviá primero el plan para registrar la cancelación en línea.'); return }
    pendingCancel = { rowId: sourcePlan.id || sourcePlan.remoteId, itemId: item.id, mode }
    $('cancelActivityTitle').textContent = item.topic || 'Capacitación sin tema'
    $('cancelActivityContext').textContent = `${sourcePlan.delegation} · ${item.date || 'Sin fecha'}. La información original se conservará en el historial.`
    $('cancelReason').value = ''; $('cancelError').textContent = ''
    $('activityCancelDialog').showModal()
    $('cancelReason').focus()
  }
  function adminEmailFromToken(token) {
    try { return JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).email || '' } catch (_) { return '' }
  }
  async function confirmActivityCancellation() {
    const reason = $('cancelReason').value.trim()
    if (!reason) { $('cancelError').textContent = 'Escribí el motivo de cancelación para continuar.'; $('cancelReason').focus(); return }
    if (!pendingCancel) return
    const intent = pendingCancel; const cancelledAt = now()
    const cancellation = { status: 'CANCELADA', cancellationReason: reason, cancelledAt, cancelledByRole: intent.mode === 'admin' ? 'ADMINISTRADOR' : 'DELEGACIÓN' }
    if (intent.mode === 'admin') {
      const session = getAdminSession(); const row = adminRows.find(candidate => candidate.id === intent.rowId)
      if (!session || !row) { $('cancelError').textContent = 'La sesión expiró o el plan ya no está cargado. Actualizá e intentá nuevamente.'; return }
      cancellation.cancelledBy = adminEmailFromToken(session.accessToken) || CONFIG.adminEmail || 'Administrador DDT'
      const target = (row.activities || []).find(item => item.id === intent.itemId)
      if (!target) { $('cancelError').textContent = 'La capacitación ya no está en el plan. Actualizá la vista.'; return }
      if (isCancelled(target)) { $('cancelError').textContent = 'Esta capacitación ya está cancelada.'; return }
      const activities = clone(row.activities); Object.assign(activities.find(item => item.id === intent.itemId), cancellation)
      const saved = await saveAdminRow(row, { activities }, 'Capacitación cancelada y motivo guardado en Supabase.')
      if (!saved) return
    } else {
      const current = plan()
      if (!current.remoteId || current.remoteId !== intent.rowId) { $('cancelError').textContent = 'No coincide el plan territorial actual. Recargá la página e intentá nuevamente.'; return }
      cancellation.cancelledBy = current.registrantName || `Delegación ${current.delegation}`
      try {
        const latest = await api(`/rest/v1/${TABLE}?id=eq.${encodeURIComponent(current.remoteId)}&select=*`, {}, '', current.editToken)
        if (!latest?.length) throw new Error('El plan no se encontró o el acceso de esta delegación no está disponible.')
        const latestRow = latest[0]; const activities = activitiesFromRemote(latestRow); const target = activities.find(item => item.id === intent.itemId)
        if (!target) throw new Error('La capacitación ya no está en el plan. Actualizá la página.')
        if (isCancelled(target)) throw new Error('Esta capacitación ya fue cancelada.')
        Object.assign(target, cancellation)
        const saved = await api(`/rest/v1/${TABLE}?id=eq.${encodeURIComponent(current.remoteId)}&updated_at=eq.${encodeURIComponent(latestRow.updated_at)}&select=*`, { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ activities }) }, '', current.editToken)
        if (!saved?.length) throw new Error('El plan cambió mientras se confirmaba la cancelación. Actualizá y volvé a intentarlo.')
        mergePlanFromRemote(current, saved[0]); renderPlan()
      } catch (error) { $('cancelError').textContent = `No se guardó la cancelación: ${error.message}`; return }
    }
    $('activityCancelDialog').close(); pendingCancel = null
    renderCancelledReport()
  }
  function cancellationRows() {
    return adminRows.flatMap(row => (row.activities || []).filter(isCancelled).map(item => ({ ...item, delegation: row.delegation })))
  }
  function filteredCancellationRows() {
    const month = $('cancelledMonth').value; const delegation = $('cancelledDelegation').value
    return cancellationRows().filter(item => (!month || String(item.date || '').startsWith(month)) && (!delegation || item.delegation === delegation)).sort((a,b) => String(a.date || '').localeCompare(String(b.date || '')) || String(a.delegation || '').localeCompare(String(b.delegation || '')) || String(a.startTime || '').localeCompare(String(b.startTime || '')))
  }
  function renderCancelledReport() {
    if (!$('cancelledList')) return
    const rows = filteredCancellationRows(); const delegations = new Set(rows.map(item => item.delegation))
    const projected = rows.reduce((sum, item) => sum + (Number(item.projectedParticipants) || 0), 0)
    $('cancelledSummary').textContent = `${rows.length} cancelaciones · ${delegations.size} delegaciones · ${projected.toLocaleString('es-NI')} participantes proyectados afectados.`
    const root = $('cancelledList'); root.replaceChildren()
    if (!rows.length) { root.append(text('div', 'No se registran capacitaciones canceladas para el período seleccionado.', 'cancelled-empty')); return }
    rows.forEach((item, index) => {
      const card = document.createElement('article'); card.className = 'cancelled-row'
      card.append(text('h3', `${index + 1}. ${item.delegation} · ${item.topic || 'Capacitación sin tema'}`))
      ;[[`Fecha programada: ${item.date || 'Sin fecha'}`, `Municipio: ${item.municipality || '—'}`, `Lugar: ${item.location || '—'}`, `Proyección: ${Number(item.projectedParticipants) || 0}`, `Cancelada: ${formatDateTime(item.cancelledAt)}`, `Responsable: ${item.cancelledBy || item.cancelledByRole || 'No indicado'}`].join(' · '), `Motivo: ${item.cancellationReason || 'No indicado'}`].forEach(value => card.append(text('p', value)))
      root.append(card)
    })
  }
  function buildAdminEditor(row, card, item = null, index = -1, openButton = null) {
    const rowPeriod = String(row.period || adminPeriod).slice(0, 7)
    const [periodYear, periodMonth] = rowPeriod.split('-').map(Number)
    const periodEnd = `${rowPeriod}-${String(new Date(periodYear, periodMonth, 0).getDate()).padStart(2, '0')}`
    const editor = document.createElement('div'); editor.className = 'admin-editor'
    const draft = item ? clone(item) : { ...blankActivity(), date: `${rowPeriod}-02`, draft: false }
    const grid = document.createElement('div'); grid.className = 'activity-grid'
    let targetPeriod = rowPeriod
    let dateInput = null
    ADMIN_FIELDS.forEach(([key, title, kind, choices]) => {
      let input
      if (kind === 'select') { input = selectControl(choices, draft[key]); if (draft[key] && !choices.includes(draft[key])) input.add(new Option(draft[key], draft[key])) }
      else if (kind === 'textarea') { input = document.createElement('textarea'); input.value = draft[key] || '' }
      else {
        input = inputControl(draft[key], kind)
        if (key === 'date') { dateInput = input; input.min = `${rowPeriod}-01`; input.max = periodEnd }
        if (kind === 'number') input.min = '0'
      }
      input.oninput = () => { draft[key] = kind === 'number' ? Number(input.value) : input.value }
      grid.append(label(title, input, '', key === 'observations' ? 'full' : ['topic', 'location', 'participatingInstitutions', 'additionalDates'].includes(key) ? 'wide' : ''))
    })
    if (item) {
      const monthInput = document.createElement('input'); monthInput.type = 'month'; monthInput.value = rowPeriod
      const monthField = label('Mes de la capacitación', monthInput, 'Para cambiarla de mes, elegí también la fecha principal nueva.', 'wide')
      const moveNote = text('p', '', 'admin-move-note full'); moveNote.hidden = true
      moveNote.setAttribute('role', 'status'); moveNote.setAttribute('aria-live', 'polite')
      monthInput.onchange = () => {
        const previousPeriod = targetPeriod
        const selectedPeriod = monthInput.value
        if (!/^\d{4}-\d{2}$/.test(selectedPeriod)) { monthInput.value = targetPeriod; return }
        targetPeriod = selectedPeriod
        const [year, month] = targetPeriod.split('-').map(Number)
        dateInput.min = `${targetPeriod}-01`
        dateInput.max = `${targetPeriod}-${String(new Date(year, month, 0).getDate()).padStart(2, '0')}`
        if (targetPeriod !== rowPeriod && !isDateInPeriod(draft.date, targetPeriod)) {
          draft.date = ''; dateInput.value = ''
        } else if (targetPeriod === rowPeriod && previousPeriod !== rowPeriod && !isDateInPeriod(draft.date, rowPeriod) && isDateInPeriod(item.date, rowPeriod)) {
          draft.date = item.date; dateInput.value = item.date
        }
        moveNote.hidden = targetPeriod === rowPeriod
        moveNote.textContent = targetPeriod === rowPeriod
          ? ''
          : `Cambio pendiente: indicá una fecha principal de ${periodLabel(targetPeriod)}. Se conservarán el estado y los demás datos de la capacitación.`
      }
      grid.prepend(monthField)
      grid.append(moveNote)
    }
    const buttons = document.createElement('div'); buttons.className = 'admin-toolbar'
    const saveLabel = item ? 'Guardar cambios' : 'Agregar capacitación al plan'
    const saveButton = adminButton(saveLabel, async () => {
      saveButton.disabled = true
      saveButton.textContent = item && targetPeriod !== rowPeriod ? 'Moviendo capacitación…' : 'Guardando…'
      try {
        const required = ['activityType','topic','date','startTime','endTime','municipality','location','modality','trainingProvider','participatingInstitutions','responsible']
        if (required.some(key => !String(draft[key] || '').trim()) || !isDateInPeriod(draft.date, targetPeriod) || Number(draft.projectedParticipants) <= 0 || (draft.trainingProvider === 'INTUR CENTRAL' && !String(draft.ddtFacilitator || '').trim())) { toast(`Completá todos los campos obligatorios; la fecha debe corresponder a ${periodLabel(targetPeriod).toLocaleLowerCase('es-NI')}.`); return }
        if (item && targetPeriod !== rowPeriod) {
          const moved = await moveAdminActivity(row, item, draft, targetPeriod)
          if (!moved) return
          editor.remove(); if (openButton) openButton.disabled = false
          const session = getAdminSession()
          if (session) await showAdmin(session.accessToken)
          return
        }
        const activities = clone(row.activities || [])
        if (item) activities[index] = draft
        else {
          draft.id = makeId(); draft.draft = false; draft.status = 'PROGRAMADA'; draft.addedByAdmin = true; draft.addedAt = now()
          const session = getAdminSession(); draft.addedBy = session ? adminEmailFromToken(session.accessToken) || CONFIG.adminEmail || 'Administrador DDT' : 'Administrador DDT'
          activities.push(draft)
        }
        const saved = await saveAdminRow(row, { activities }, item ? 'Capacitación actualizada en Supabase.' : `Capacitación agregada al plan de ${row.delegation} en Supabase.`)
        if (saved) renderAdmin(row.id)
      } finally {
        saveButton.disabled = false
        saveButton.textContent = saveLabel
      }
    }, 'button secondary')
    buttons.append(saveButton, adminButton('Cancelar', () => { editor.remove(); if (openButton) openButton.disabled = false }))
    editor.append(grid, buttons); card.append(editor)
    if (openButton) openButton.disabled = true
  }
  function renderAdmin(openId = null) {
    const delegationFilter = $('adminDelegationFilter').value, statusFilter = $('adminStatusFilter').value, query = $('adminSearch').value.trim().toLocaleLowerCase('es')
    const filtered = adminRows.filter(row => (!delegationFilter || row.delegation === delegationFilter) && (!statusFilter || row.status === statusFilter) && (!query || JSON.stringify(row).toLocaleLowerCase('es').includes(query)))
    const totalActivities = adminRows.reduce((sum, row) => sum + activeActivities(row.activities).length, 0)
    const totalCancelled = adminRows.reduce((sum, row) => sum + cancelledActivities(row.activities).length, 0)
    const totalParticipants = adminRows.reduce((sum, row) => sum + activeActivities(row.activities).reduce((subtotal, item) => subtotal + (Number(item.projectedParticipants) || 0), 0), 0)
    $('adminDelegations').textContent = `${new Set(adminRows.map(row => row.delegation)).size} / 17`; $('adminActivities').textContent = totalActivities; $('adminCancelled').textContent = totalCancelled; $('adminParticipants').textContent = totalParticipants.toLocaleString('es-NI'); $('adminSubmitted').textContent = adminRows.filter(row => row.status === 'ENVIADO').length
    $('adminDownloadComplete').disabled = !adminRows.length
    $('adminDownloadExcelComplete').disabled = !adminRows.some(row => row.status === 'ENVIADO' && (row.activities || []).some(activity => !activity.draft))
    $('adminDownloadCentral').disabled = !adminRows.some(row => row.status === 'ENVIADO' && (row.activities || []).some(activity => !activity.draft && !isCancelled(activity)))
    const root = $('adminList'); const expandedIds = new Set([...root.querySelectorAll('details[open]')].map(el => el.dataset.rowId)); root.replaceChildren()
    if (!filtered.length) { root.append(text('div', 'No hay registros para los filtros seleccionados.', 'admin-empty')); return }
    filtered.forEach(row => {
      const noActivitiesDeclaration = isNoActivitiesDeclaration(row)
      const details = document.createElement('details'); details.className = 'admin-card'; details.dataset.rowId = row.id; details.open = row.id === openId || expandedIds.has(row.id)
      const summary = document.createElement('summary'); const count = activeActivities(row.activities).length; const cancelled = cancelledActivities(row.activities).length; const projected = activeActivities(row.activities).reduce((sum, item) => sum + (Number(item.projectedParticipants) || 0), 0)
      const identity = document.createElement('div'); identity.append(text('strong', row.delegation), text('small', row.region))
      const contact = document.createElement('div'); contact.append(text('strong', row.registrant_name), text('small', row.registrant_role || 'Cargo no indicado'))
      const totals = document.createElement('div'); totals.append(text('strong', noActivitiesDeclaration ? 'Sin capacitaciones' : `${count} vigentes`), text('small', noActivitiesDeclaration ? 'Aviso recibido para este mes' : `${projected} participantes${cancelled ? ` · ${cancelled} canceladas` : ''}`))
      const state = text('span', noActivitiesDeclaration ? 'Sin capacitaciones' : row.status === 'ENVIADO' ? 'Enviado' : 'Borrador', `admin-state${row.status === 'ENVIADO' ? ' sent' : ''}`)
      summary.append(identity, contact, totals, state)
      const body = document.createElement('div'); body.className = 'admin-detail'
      const contactGrid = document.createElement('div'); contactGrid.className = 'admin-contact'
      ;[['Registró', row.registrant_name], ['Cargo', row.registrant_role], ['Correo', row.registrant_email], ['Teléfono', row.registrant_phone], ['Última actualización', formatDateTime(row.updated_at)], ['Estado', noActivitiesDeclaration ? 'Sin capacitaciones planificadas' : row.status]].forEach(([name, value]) => contactGrid.append(adminField(name, value)))
      body.append(contactGrid)
      if (noActivitiesDeclaration) body.append(text('p', `${displayDelegationName(row.delegation)} informó que no tiene capacitaciones planificadas para ${periodLabel(String(row.period || '2026-11-01').slice(0, 7))}.`, 'admin-no-training-notice'))
      const statusRow = document.createElement('div'); statusRow.className = 'admin-toolbar'
      const select = selectControl(['BORRADOR', 'ENVIADO'], row.status)
      statusRow.append(label('Cambiar estado del plan', select), adminButton('Guardar estado', async () => { if (select.value !== row.status && confirm(`¿Cambiar el estado de ${row.delegation} a ${select.value}?`)) await saveAdminRow(row, { status: select.value }, 'Estado actualizado.'); else if (select.value === row.status) toast('El estado no cambió.') }, 'button secondary'), adminButton('＋ Agregar capacitación', () => buildAdminEditor(row, body), 'button secondary'))
      if (row.period && row.status === 'ENVIADO') {
        const permissionPanel = document.createElement('div'); permissionPanel.className = 'admin-edit-permission'
        const permissionCopy = document.createElement('div'); permissionCopy.className = 'admin-edit-permission-copy'
        permissionCopy.append(text('strong', 'Edición del plan enviado'), text('small', `${displayDelegationName(row.delegation)} · ${periodLabel(String(row.period).slice(0, 7))}`))
        const permissionStatus = text('span', 'Consultando permiso…', 'admin-edit-permission-status')
        permissionStatus.setAttribute('role', 'status'); permissionStatus.setAttribute('aria-live', 'polite')
        permissionPanel.append(permissionCopy, permissionStatus)
        body.append(statusRow, permissionPanel)
        api(`/rest/v1/sat_plan_edit_permissions?period=eq.${row.period}&delegation=eq.${encodeURIComponent(row.delegation)}&select=enabled`, {}, getAdminSession()?.accessToken || '').then(rows => {
          let enabled = rows[0]?.enabled === true
          permissionStatus.textContent = enabled ? 'Edición permitida' : 'Solo consulta'
          permissionStatus.classList.toggle('is-enabled', enabled)
          const permissionButton = adminButton(enabled ? 'Quitar permiso de edición' : 'Permitir editar a la delegación', async () => {
            const next = !enabled
            const month = periodLabel(String(row.period).slice(0, 7))
            const question = next
              ? `¿Permitir que ${displayDelegationName(row.delegation)} edite el plan enviado de ${month}?`
              : `¿Quitar el permiso de edición de ${displayDelegationName(row.delegation)} para ${month}?`
            if (!confirm(question)) return
            const session = getAdminSession()
            if (!session) { toast('La sesión administrativa expiró. Iniciá sesión nuevamente.'); return }
            permissionButton.disabled = true
            try {
              await api('/rest/v1/sat_plan_edit_permissions?on_conflict=period,delegation', {
                method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
                body: JSON.stringify({ period: row.period, delegation: row.delegation, enabled: next })
              }, session.accessToken)
              enabled = next
              permissionStatus.textContent = enabled ? 'Edición permitida' : 'Solo consulta'
              permissionStatus.classList.toggle('is-enabled', enabled)
              permissionButton.textContent = enabled ? 'Quitar permiso de edición' : 'Permitir editar a la delegación'
              toast(enabled
                ? `${displayDelegationName(row.delegation)} puede editar su plan de ${month}. Pedile que actualice la página para ver los controles.`
                : `Se quitó el permiso de edición de ${displayDelegationName(row.delegation)} para ${month}.`)
            } catch (error) { toast('No se pudo actualizar el permiso: ' + error.message) }
            finally { permissionButton.disabled = false }
          }, 'button secondary')
          permissionPanel.append(permissionButton)
        }).catch(error => { permissionStatus.textContent = 'No se pudo consultar el permiso'; toast(error.message) })
      } else body.append(statusRow)
      if (row.status === 'ENVIADO') {
        const downloads = document.createElement('div'); downloads.className = 'admin-downloads'
        downloads.append(text('p', `Descargas disponibles para el plan enviado de ${row.delegation}.`))
        downloads.append(adminButton('▣ Descargar plan en Word', () => exportPlan('word', { id: row.id, period: row.period, legacy: row.legacy, delegation: row.delegation, activities: row.activities || [] }, null), 'button word'), adminButton('▦ Descargar plan en Excel', () => exportPlan('excel', row, null), 'button excel'), adminButton('▧ Generar imagen PNG', () => exportPlan('image', { id: row.id, period: row.period, legacy: row.legacy, delegation: row.delegation, activities: row.activities || [] }, null), 'button image'))
        body.append(downloads)
      }
      ;(row.activities || []).forEach((item, index) => {
        const cancelledItem = isCancelled(item)
        const card = document.createElement('details'); card.className = `admin-activity-card${cancelledItem ? ' is-cancelled' : ''}`
        const heading = document.createElement('summary'); heading.className = 'admin-activity-heading'
        const titleWrap = document.createElement('span'); titleWrap.className = 'activity-status'; titleWrap.append(text('strong', `${index + 1}. ${item.topic || 'Capacitación sin tema'}`)); if (cancelledItem) titleWrap.append(text('span', 'CANCELADA', 'cancelled-badge')); heading.append(titleWrap)
        const fieldGrid = document.createElement('div'); fieldGrid.className = 'admin-all-fields'
        ADMIN_FIELDS.forEach(([key, title]) => fieldGrid.append(adminField(title, ['startTime', 'endTime'].includes(key) ? formatActivityTime(item[key]) : item[key])))
        if (cancelledItem) {
          fieldGrid.append(adminField('Fecha de cancelación', formatDateTime(item.cancelledAt)), adminField('Cancelada por', item.cancelledBy || item.cancelledByRole))
          const reason = text('div', `Motivo: ${item.cancellationReason || 'No indicado'}`, 'cancelled-reason'); fieldGrid.append(reason)
        }
        if (Array.isArray(item.moveHistory) && item.moveHistory.length) {
          const history = item.moveHistory.map(move => `${periodLabel(move.fromPeriod)} → ${periodLabel(move.toPeriod)} · ${formatDateTime(move.movedAt)} · ${move.movedBy || 'Administrador DDT'}`).join(' | ')
          fieldGrid.append(adminField('Historial de traslados', history))
        }
        const actions = document.createElement('div'); actions.className = 'admin-toolbar'
        if (!cancelledItem) actions.append(adminButton('Editar capacitación', event => buildAdminEditor(row, card, item, index, event.currentTarget), 'button secondary'), adminButton('Cancelar capacitación', () => openCancellation(row, item, 'admin'), 'button admin-danger'))
        card.append(heading, fieldGrid, actions); body.append(card)
      })
      details.append(summary, body); root.append(details)
    })
  }
  function bindEvents() {
    const menuToggle = $('menuToggle'), menuScrim = $('menuScrim')
    const closeMenu = () => {
      document.body.classList.remove('nav-open')
      menuToggle.setAttribute('aria-expanded', 'false')
      menuToggle.setAttribute('aria-label', 'Abrir menú')
      menuScrim.hidden = true
    }
    menuToggle.onclick = () => {
      const open = !document.body.classList.contains('nav-open')
      document.body.classList.toggle('nav-open', open)
      menuToggle.setAttribute('aria-expanded', String(open))
      menuToggle.setAttribute('aria-label', open ? 'Cerrar menú' : 'Abrir menú')
      menuScrim.hidden = !open
    }
    menuScrim.onclick = closeMenu
    document.addEventListener('keydown', event => { if (event.key === 'Escape') closeMenu() })
    window.addEventListener('resize', () => { if (window.innerWidth > 760) closeMenu() })
    $('helpClose').onclick = () => $('helpDialog').close()
    document.querySelectorAll('.sidebar nav a').forEach(link => {
      link.addEventListener('click', event => {
        if (link.id !== 'satRosterLink' && link.getAttribute('href') !== '#help' && participantRoster?.isOpen()) {
          if (!participantRoster.close()) { event.preventDefault(); return }
          if (reportCanOpen()) $('delegateView').hidden = false
        }
        if (link.id === 'satRosterLink') {
          event.preventDefault()
          if (!participantRoster || !reportCanOpen()) return
          $('delegateView').hidden = true
          $('delegationReports').hidden = true
          participantRoster.open()
        } else if (link.id === 'satReportsLink') {
          event.preventDefault()
          if (!reportCanOpen()) return
          openSatReport()
        } else if (link.getAttribute('href') === '#help') {
          event.preventDefault()
          $('helpDialog').showModal()
          closeMenu()
          return
        } else {
          if (!$('delegationReports').hidden && reportCanOpen()) {
            $('delegationReports').hidden = true
            $('delegateView').hidden = false
          }
        }
        if (link.id !== 'satRosterLink' && link.id !== 'satReportsLink' && link.id !== 'satAccountsLink' && document.querySelector(link.getAttribute('href'))?.closest('[hidden]')) {
          event.preventDefault()
          const destination = !$('satDelegationAccess').hidden ? $('satDelegationAccess') : $('adminView')
          destination.scrollIntoView({ behavior: 'smooth', block: 'start' })
        }
        document.querySelectorAll('.sidebar nav a').forEach(item => { item.classList.remove('active'); item.removeAttribute('aria-current') })
        link.classList.add('active')
        link.setAttribute('aria-current', 'page')
        closeMenu()
      })
    })
    $('addFirst').onclick = addActivity
    $('addActivityTop').onclick = addActivity
    $('stepNav1').onclick = () => showDelegationStep(1)
    $('stepNav2').onclick = () => showDelegationStep(2)
    $('step1Continue').onclick = () => {
      const issues = registrantStepIssues()
      if (issues.length) { showIssuesInStep(issues, 1); return }
      showDelegationStep(2)
    }
    $('step2Back').onclick = () => showDelegationStep(1)
    $('submitPlan').onclick = () => requestPlanSubmission(!hasActivitiesToSubmit(plan().activities))
    $('confirmSubmitPlan').onclick = async () => {
      const button = $('confirmSubmitPlan')
      button.disabled = true
      try {
        const isNoActivitiesSubmission = pendingNoActivitiesSubmission
        if (await savePlan('ENVIADO', isNoActivitiesSubmission)) {
          pendingNoActivitiesSubmission = false
          $('submitConfirmDialog').close()
        }
      } finally { button.disabled = false }
    }
    $('downloadWord').onclick = event => exportPlan('word', plan(), event.currentTarget)
    $('downloadExcel').onclick = event => exportPlan('excel', plan(), event.currentTarget)
    $('adminAccess').onclick = async () => { if (participantRoster?.isOpen() && !participantRoster.close()) return; if (reportCanOpen()) $('delegateView').hidden = false; const session = getAdminSession(); if (session) await showAdmin(session.accessToken); else $('adminDialog').showModal() }
    $('adminResetMonth').onclick = requestAdminMonthReset
    $('confirmAdminResetMonth').onclick = confirmAdminMonthReset
    $('adminLoginForm').onsubmit = adminLogin
    $('assignDdtStaff').onclick = openAssignmentDialog
    $('adminPlanDdt').onclick = openPlanDdt
    $('ddtBack').onclick = () => { $('planDdtView').hidden = true; $('adminDashboard').hidden = false }
    $('downloadDdtWord').onclick = event => downloadDdtPlan(event.currentTarget, 'Word')
    $('downloadDdtExcel').onclick = event => downloadDdtPlan(event.currentTarget, 'Excel')
    $('adminLogout').onclick = () => { $('satPasswordRevealDialog').close(); sessionStorage.removeItem(ADMIN_SESSION_KEY); $('adminView').hidden = true; $('delegateView').hidden = true; $('satAccountsLink').hidden = true; $('satAccounts').hidden = true; $('satAccountsMessage').textContent = ''; $('satDelegationAccess').hidden = false; $('headerDelegationName').textContent = 'Sin sesión'; $('selectedPeriodLabel').hidden = false; toast('Sesión administrativa cerrada.') }
    setupDelegationPeriodPicker()
    setupAdminPeriodPicker()
    setupDelegationAccess()
    $('adminDownloadComplete').onclick = event => exportPlan('wordComplete', adminRows, event.currentTarget)
    $('adminDownloadExcelComplete').onclick = event => exportPlan('excelComplete', adminRows, event.currentTarget)
    $('adminDownloadCentral').onclick = event => exportForSatCentral(event.currentTarget)
    $('adminCancelledOpen').onclick = () => { renderCancelledReport(); $('cancelledDialog').showModal() }
    $('cancelledClose').onclick = () => $('cancelledDialog').close()
    $('cancelledMonth').onchange = renderCancelledReport; $('cancelledDelegation').onchange = renderCancelledReport
    setOptions($('cancelledDelegation'), ['Todas las delegaciones', ...DELEGATIONS], 'Todas las delegaciones'); $('cancelledDelegation').options[0].value = ''
    $('cancelledDownload').onclick = async event => {
      const button = event.currentTarget; const originalLabel = button.textContent
      try { button.disabled = true; button.textContent = 'Generando informe…'; await window.SATPlanExports.cancellationReport({ rows: filteredCancellationRows(), month: $('cancelledMonth').value }); toast('Informe de cancelaciones descargado en Word.') }
      catch (error) { toast(`No se pudo generar el informe: ${error.message}`) }
      finally { button.disabled = false; button.textContent = originalLabel }
    }
    $('confirmCancelActivity').onclick = confirmActivityCancellation
    $('cancelReason').oninput = () => { $('cancelError').textContent = '' }
    setOptions($('adminDelegationFilter'), ['Todas', ...DELEGATIONS], 'Todas'); $('adminDelegationFilter').options[0].value = ''
    $('adminDelegationFilter').onchange = renderAdmin; $('adminStatusFilter').onchange = renderAdmin; $('adminSearch').oninput = renderAdmin
    $('adminRefresh').onclick = async () => { const session = getAdminSession(); if (!session) return; await showAdmin(session.accessToken); renderCancelledReport(); toast('Informe actualizado.') }
  }
  const satReportMonthNames = ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre']
  const satReportNumber = new Intl.NumberFormat('es-NI')
  const satReportPercent = new Intl.NumberFormat('es-NI',{maximumFractionDigits:1})
  const satReportTime = new Intl.DateTimeFormat('es-NI',{dateStyle:'short',timeStyle:'short',timeZone:'America/Managua'})
  const satReportDate = new Intl.DateTimeFormat('es-NI',{day:'numeric',month:'short',timeZone:'UTC'})
  let satReportState = {session:null,data:null,mode:'month',month:1,request:0}
  const reportCanOpen = () => Boolean(delegationSession && delegationAccount && !delegationAccount.must_change_password && $('adminView').hidden)
  function satReportNode(tag, value, className) {
    const el = document.createElement(tag)
    if (value !== undefined) el.textContent = value
    if (className) el.className = className
    return el
  }
  function satReportCounts(rows) {
    return rows.reduce((sum, item) => {
      if (item.valid) {
        sum.reported++; sum.actual += item.participants; sum.men += item.men; sum.women += item.women
      } else if (item.status === 'DESARROLLADA') sum.pending++
      else if (item.status === 'CANCELADA') sum.cancelled++
      else if (item.status === 'PROGRAMADA' || item.status === 'REPROGRAMADA') { sum.programmed++; sum.projected += item.projected }
      return sum
    }, {reported:0,actual:0,men:0,women:0,pending:0,cancelled:0,programmed:0,projected:0})
  }
  function satReportSummaryCard(label, value) {
    const box = satReportNode('article',undefined,'sat-r-kpi')
    box.append(satReportNode('span',label),satReportNode('strong',typeof value === 'number' ? satReportNumber.format(value) : value))
    return box
  }
  function satReportTable(headers, rows) {
    const wrap = satReportNode('div',undefined,'sat-r-table-wrap'), table = satReportNode('table',undefined,'sat-r-table')
    const head = table.createTHead().insertRow(), body = table.createTBody()
    headers.forEach(label => { const th = satReportNode('th',label); th.scope='col'; head.append(th) })
    rows.forEach(cells => {
      const row = body.insertRow()
      cells.forEach(value => {
        const td = row.insertCell()
        if (value instanceof Node) td.append(value)
        else td.textContent = value
      })
    })
    wrap.append(table)
    return wrap
  }
  function clearSatReport() {
    satReportState = {session:null,data:null,mode:'month',month:1,request:satReportState.request+1}
    $('delegationReports').hidden = true
    $('satReportsLink').hidden = true
    $('satReportsLink').classList.remove('active')
    $('satReportsLink').removeAttribute('aria-current')
    $('satReportBody').replaceChildren()
    $('satReportBody').setAttribute('aria-busy','false')
    $('satReportRefresh').disabled = false
  }
  function renderSatReport() {
    const data = satReportState.data
    if (!data || !reportCanOpen() || satReportState.session !== delegationSession) return
    const month = satReportState.month, annual = satReportState.mode === 'year'
    const body = $('satReportBody'), rows = annual ? data.activities : data.activities.filter(a => a.month===month)
    const totals = satReportCounts(rows)
    const target = annual ? data.targets.reduce((a,b)=>a+b,0) : data.targets[month-1]
    const percentage = target > 0 ? Math.round(totals.actual / target * 1000) / 10 : null
    const pct = percentage === null ? '—' : satReportPercent.format(percentage)+'%'
    const monthName = satReportMonthNames[month-1]
    const hero = satReportNode('div',undefined,'sat-r-hero')
    const score = satReportNode('article',undefined,'sat-r-score')
    score.dataset.met = String(target > 0 && totals.actual >= target)
    score.append(satReportNode('span','Delegación · Solo lectura','sat-r-eyebrow'),satReportNode('h2',data.delegation),satReportNode('p',annual?'Resumen anual · Enero a diciembre 2027':monthName+' 2027'),satReportNode('strong',pct))
    if (percentage !== null) {
      const track = satReportNode('div',undefined,'sat-r-track'), bar=satReportNode('i')
      track.setAttribute('role','progressbar'); track.setAttribute('aria-label','Cumplimiento de la meta')
      track.setAttribute('aria-valuenow',String(Math.min(percentage,100))); track.setAttribute('aria-valuetext',pct)
      bar.style.width = Math.min(100,Math.max(0,percentage))+'%'; track.append(bar); score.append(track)
    }
    score.append(satReportNode('p',target===0?'No hay meta POA asignada para este mes.':totals.actual>=target?'Meta alcanzada':'Faltan '+satReportNumber.format(target-totals.actual)+' protagonistas para la meta.'))
    const kpis = satReportNode('div',undefined,'sat-r-kpis')
    ;[[annual?'Meta anual POA':'Meta mensual POA',target],['Protagonistas reportados',totals.actual],['Actividades',rows.length],['Con reporte válido',totals.reported],['Pendientes de ejecutar',totals.programmed],['Participantes proyectados',totals.projected],['Hombres / Mujeres',satReportNumber.format(totals.men)+' / '+satReportNumber.format(totals.women)]].forEach(([label,count])=>kpis.append(satReportSummaryCard(label,count)))
    hero.append(score,kpis)
    const detail = satReportNode('section',undefined,'sat-r-surface')
    detail.append(satReportNode('h3',annual?'Seguimiento por mes':'Actividades de '+monthName.toLowerCase()),satReportNode('p',annual?'La meta y los registros corresponden a todo 2027.':'Pendientes de reporte: '+totals.pending+' · Canceladas: '+totals.cancelled+'.'))
    if (annual) {
      const annualRows=data.targets.map((goal,i)=>{
        const counted=satReportCounts(data.activities.filter(a=>a.month===i+1))
        return [satReportMonthNames[i],satReportNumber.format(goal),satReportNumber.format(counted.programmed),satReportNumber.format(counted.actual),goal>0?satReportPercent.format(counted.actual/goal*100)+'%':'—']
      })
      detail.append(satReportTable(['Mes','Meta POA','Programadas','Reportados','Cumplimiento'],annualRows))
    } else if (rows.length) {
      detail.append(satReportTable(['Fecha y capacitación','Estado en Central','Protagonistas'],rows.map(a=>{
        const desc=satReportNode('div')
        const day=new Date(a.date+'T00:00:00Z')
        desc.append(satReportNode('small',Number.isNaN(day.getTime())?'Fecha no disponible':satReportDate.format(day)),satReportNode('strong',a.topic||'Capacitación sin título'))
        if(a.municipality) desc.append(satReportNode('small',a.municipality))
        const label=a.valid?'Reportada':a.status==='DESARROLLADA'?'Asistencia pendiente':a.status==='CANCELADA'?'Cancelada':a.status==='PROGRAMADA'?'Programada':a.status==='REPROGRAMADA'?'Reprogramada':'Sin estado'
        const badge=satReportNode('span',label,'sat-r-tag')
        badge.dataset.state=a.valid?'valid':a.status==='CANCELADA'?'cancelled':'other'
        const count=satReportNode('div',a.valid?satReportNumber.format(a.participants):['PROGRAMADA','REPROGRAMADA'].includes(a.status)?satReportNumber.format(a.projected):'—')
        if(a.valid || ['PROGRAMADA','REPROGRAMADA'].includes(a.status)) count.append(satReportNode('small',a.valid?a.men+' H · '+a.women+' M':'Proyectados, no suman al avance'))
        return [desc,badge,count]
      })))
    } else detail.append(satReportNode('div','SAT Central no tiene actividades de tu delegación para este mes.','sat-r-empty'))
    let checked=''
    if(data.consultedAt){const d=new Date(data.consultedAt);if(!Number.isNaN(d.getTime()))checked=' · Última sincronización: '+satReportTime.format(d)}
    body.replaceChildren(hero,detail,satReportNode('p','Fuente: SAT Central y POA 2027. El cumplimiento solo cuenta asistencias reportadas y validadas en Central.'+checked,'sat-r-note'))
    syncSatReportPeriodControls()
  }
  async function loadSatReport() {
    if (!reportCanOpen()) return
    const session=delegationSession, request=++satReportState.request, body=$('satReportBody')
    let updated=false
    body.setAttribute('aria-busy','true'); $('satReportRefresh').disabled=true; satReportState.data=null
    body.replaceChildren(satReportNode('p','Consultando SAT Central…','sat-r-empty'))
    try {
      const data=await api('/rest/v1/rpc/sat_my_delegation_report',{method:'POST',body:JSON.stringify({p_year:2027})},session.access_token)
      if (request!==satReportState.request || delegationSession!==session || !reportCanOpen()) return
      if (!data || data.delegation!==delegationAccount.delegation || data.year!==2027 || !Array.isArray(data.targets) || data.targets.length!==12 || !data.targets.every(n=>Number.isInteger(n)&&n>=0) || !Array.isArray(data.activities)) throw new Error('Reporte no válido')
      satReportState.data=data; satReportState.session=session; updated=true
    } catch (error) {
      if(request!==satReportState.request || delegationSession!==session || !reportCanOpen()) return
      body.replaceChildren(satReportNode('p',error.sessionExpired?'Tu sesión venció. Iniciá sesión de nuevo para consultar el reporte.':'No se pudo consultar SAT Central. Tocá Actualizar para intentar de nuevo.','sat-r-empty'))
    } finally {
      if(request===satReportState.request){body.setAttribute('aria-busy','false'); $('satReportRefresh').disabled=false}
    }
    if(updated)renderSatReport()
  }
  function openSatReport() {
    if(!reportCanOpen()) return
    if($('delegationReports').hidden) {
      const current = new Intl.DateTimeFormat('en-CA',{year:'numeric',month:'2-digit',timeZone:'America/Managua'}).formatToParts(new Date())
      const year=Number(current.find(p=>p.type==='year')?.value), month=Number(current.find(p=>p.type==='month')?.value)
      const selected = /^2027-(0[1-9]|1[0-2])$/.test(selectedPlanPeriod) ? Number(selectedPlanPeriod.slice(-2)) : year===2027 ? month : year>2027 ? 12 : 1
      satReportState.month=selected
      $('satReportMonth').value=String(selected)
      syncSatReportPeriodControls()
      $('delegateView').hidden=true; $('delegationReports').hidden=false
      $('satReportTitle').focus({preventScroll:true}); $('delegationReports').scrollIntoView({block:'start'})
    }
    void loadSatReport()
  }
  function syncSatReportPeriodControls() {
    const annual=satReportState.mode==='year'
    $('satReportMonthly').setAttribute('aria-pressed',String(!annual))
    $('satReportAnnual').setAttribute('aria-pressed',String(annual))
    $('satReportMonthControl').hidden=annual
    $('satReportMonth').disabled=annual
  }
  function bindSatReport() {
    $('satReportMonth').replaceChildren(...satReportMonthNames.map((name,i)=>new Option(name+' 2027',String(i+1))))
    $('satReportMonth').onchange=()=>{if(satReportState.mode!=='month')return; satReportState.month=Number($('satReportMonth').value); renderSatReport()}
    for(const [id,mode] of [['satReportMonthly','month'],['satReportAnnual','year']]){
      $(id).onclick=()=>{satReportState.mode=mode;syncSatReportPeriodControls();renderSatReport()}
    }
    $('satReportRefresh').onclick=()=>void loadSatReport()
  }

  participantRoster = window.createSatParticipantRoster?.({canUse: reportCanOpen, getSession: () => delegationSession, delegation: () => delegationAccount?.delegation, defaultMonth: () => /^2027-(0[1-9]|1[0-2])$/.test(selectedPlanPeriod) ? Number(selectedPlanPeriod.slice(-2)) : 1, rpc: (name, body, token) => api('/rest/v1/rpc/'+name,{method:'POST',body:JSON.stringify(body)},token)})
  connectionBanner(); setupSelectors(); bindSatReport(); bindEvents(); ensureSelectedPlan(); renderPlan()
})()
