/* Generación local de planes mensuales editables. No envía información fuera de Supabase. */
(() => {
  'use strict'
  const xml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char])
  const textBytes = value => new TextEncoder().encode(value)
  const formatTime12 = value => {
    const raw = String(value ?? '').trim()
    if (!raw) return ''
    const match = /^(\d{1,2})(?::(\d{2})(?::(\d{2})(?:\.\d+)?)?)?$/.exec(raw)
    if (!match) return raw
    const hour = Number(match[1]), minute = Number(match[2] || 0), second = Number(match[3] || 0)
    if (hour > 23 || minute > 59 || second > 59) return raw
    return `${hour % 12 || 12}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'a. m.' : 'p. m.'}`
  }
  window.SATFormatTime12 = formatTime12
  const safeName = value => String(value || 'DELEGACION').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '').toUpperCase()
  const periodKey = plan => {
    const explicit = String(plan?.period || '').slice(0, 7)
    if (/^\d{4}-(0[1-9]|1[0-2])$/.test(explicit)) return explicit
    const activityDate = (plan?.activities || []).find(item => /^\d{4}-(0[1-9]|1[0-2])-\d{2}$/.test(String(item.date || '')))?.date
    return activityDate ? String(activityDate).slice(0, 7) : '2026-11'
  }
  const periodInfo = plan => {
    const [year, month] = periodKey(plan).split('-').map(Number)
    const monthName = new Intl.DateTimeFormat('es-NI', { month: 'long' }).format(new Date(year, month - 1, 1))
    const title = `${monthName[0].toLocaleUpperCase('es-NI')}${monthName.slice(1)} ${year}`
    const upper = title.toLocaleUpperCase('es-NI')
    return { title, upper, slug: `${safeName(monthName)}_${year}`, sheetName: `PLAN ${upper}` }
  }
  const fileName = (extension, planOrDelegation) => {
    const plan = typeof planOrDelegation === 'object' && planOrDelegation !== null ? planOrDelegation : { delegation: planOrDelegation }
    return `PLAN_MENSUAL_${periodInfo(plan).slug}_${safeName(plan.delegation || 'COMPLETO')}.${extension}`
  }
  const dateLabel = value => {
    if (!value) return 'Sin fecha registrada'
    const [year, month, day] = String(value).split('-').map(Number)
    if (!year || !month || !day) return String(value)
    return new Intl.DateTimeFormat('es-NI', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(year, month - 1, day))
  }
  const ddtDateLabel = value => {
    const [year, month, day] = String(value || '').split('-').map(Number)
    if (!year || !month || !day) return 'Fecha pendiente de confirmar'
    const date = new Date(year, month - 1, day)
    const weekday = new Intl.DateTimeFormat('es-NI', { weekday: 'long' }).format(date)
    const monthName = new Intl.DateTimeFormat('es-NI', { month: 'long' }).format(date)
    return `${weekday[0].toLocaleUpperCase('es-NI')}${weekday.slice(1)} ${day} de ${monthName} de ${year}`
  }
  const timeRange = item => [formatTime12(item.startTime), formatTime12(item.endTime)].filter(Boolean).join(' - ')
  const delegationTitle = delegation => ['RACCN', 'RACCS'].includes(String(delegation).toUpperCase()) ? 'DELEGACIÓN REGIONAL DE' : 'DELEGACIÓN DEPARTAMENTAL DE'
  const activities = plan => [...(plan.activities || [])].filter(item => String(item.status || '').toUpperCase() !== 'CANCELADA' && !item.draft && (!item.date || String(item.date).startsWith(`${periodKey(plan)}-`))).sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')) || String(a.startTime || '').localeCompare(String(b.startTime || '')))
  const crcTable = (() => { const table = new Uint32Array(256); for (let n = 0; n < 256; n += 1) { let c = n; for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1); table[n] = c >>> 0 } return table })()
  const crc32 = bytes => { let c = 0xffffffff; for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
  const zip = files => {
    const entries = files.map(({ name, content }) => ({ name, nameBytes: textBytes(name), bytes: typeof content === 'string' ? textBytes(content) : content }))
    let offset = 0; const locals = []; const central = []
    const part = (length, write) => { const out = new Uint8Array(length); const view = new DataView(out.buffer); write(view, out); return out }
    entries.forEach(entry => {
      const crc = crc32(entry.bytes)
      const local = part(30 + entry.nameBytes.length + entry.bytes.length, (view, out) => { view.setUint32(0, 0x04034b50, true); view.setUint16(4, 20, true); view.setUint16(8, 0, true); view.setUint32(14, crc, true); view.setUint32(18, entry.bytes.length, true); view.setUint32(22, entry.bytes.length, true); view.setUint16(26, entry.nameBytes.length, true); out.set(entry.nameBytes, 30); out.set(entry.bytes, 30 + entry.nameBytes.length) })
      const record = part(46 + entry.nameBytes.length, (view, out) => { view.setUint32(0, 0x02014b50, true); view.setUint16(4, 20, true); view.setUint16(6, 20, true); view.setUint32(16, crc, true); view.setUint32(20, entry.bytes.length, true); view.setUint32(24, entry.bytes.length, true); view.setUint16(28, entry.nameBytes.length, true); view.setUint32(42, offset, true); out.set(entry.nameBytes, 46) })
      locals.push(local); central.push(record); offset += local.length
    })
    const centralSize = central.reduce((sum, value) => sum + value.length, 0)
    const end = part(22, view => { view.setUint32(0, 0x06054b50, true); view.setUint16(8, entries.length, true); view.setUint16(10, entries.length, true); view.setUint32(12, centralSize, true); view.setUint32(16, offset, true) })
    const all = [...locals, ...central, end]; const total = all.reduce((sum, value) => sum + value.length, 0); const output = new Uint8Array(total); let cursor = 0; all.forEach(value => { output.set(value, cursor); cursor += value.length }); return output
  }
  const download = (bytes, type, name) => { const link = document.createElement('a'); link.href = URL.createObjectURL(new Blob([bytes], { type })); link.download = name; document.body.append(link); link.click(); setTimeout(() => { URL.revokeObjectURL(link.href); link.remove() }, 1000) }
  const monthlyPlanImage = async plan => {
    const rows = activities(plan)
    const width = 1840, margin = 54, tableWidth = width - margin * 2, headerHeight = 72
    const columns = [
      { title: 'FECHA', width: 138, value: item => item.date ? dateLabel(item.date).toLocaleUpperCase('es-NI') : 'PENDIENTE' },
      { title: 'ACTIVIDAD', width: 350, value: item => item.topic || 'Capacitación sin tema', secondary: item => [item.activityType, item.additionalDates ? `Fechas adicionales: ${item.additionalDates}` : '', item.observations].filter(Boolean).join(' · ') },
      { title: 'HORARIO', width: 158, value: item => scheduleLabel(item) || 'Por confirmar' },
      { title: 'LUGAR', width: 300, value: item => item.location || 'Por confirmar' },
      { title: 'MUNICIPIO', width: 180, value: item => item.municipality || 'Por confirmar' },
      { title: 'PROYECCIÓN', width: 145, value: item => Number(item.projectedParticipants) > 0 ? `${Number(item.projectedParticipants).toLocaleString('es-NI')} personas` : 'Pendiente' },
      { title: 'INSTITUCIÓN / RESPONSABLE', width: 461, value: item => {
        const provider = String(item.trainingProvider || '').trim().toUpperCase() === 'INTUR CENTRAL' ? 'INTUR CENTRAL · Facilitación DDT' : (item.trainingProvider || '')
        return [provider, item.ddtFacilitator || item.responsible, item.participatingInstitutions ? `Participan: ${item.participatingInstitutions}` : ''].filter(Boolean).join(' · ') || 'Por confirmar'
      } },
    ]
    const totalParticipants = rows.reduce((sum, item) => sum + (Number(item.projectedParticipants) || 0), 0)
    const ctxProbe = document.createElement('canvas').getContext('2d')
    const wrap = (value, maxWidth, font) => {
      const text = String(value || '—').replace(/\s+/g, ' ').trim() || '—'
      ctxProbe.font = font
      const lines = []; let line = ''
      text.split(' ').forEach(word => {
        const candidate = line ? `${line} ${word}` : word
        if (line && ctxProbe.measureText(candidate).width > maxWidth) { lines.push(line); line = word }
        else line = candidate
      })
      if (line) lines.push(line)
      return lines
    }
    const bodyRows = rows.map(item => {
      const cells = columns.map((column, index) => ({
        lines: wrap(column.value(item), column.width - 28, index === 1 ? '700 25px Arial' : '600 22px Arial'),
        secondary: index === 1 && column.secondary ? wrap(column.secondary(item), column.width - 28, '400 17px Arial') : [],
      }))
      const lineCount = Math.max(...cells.map(cell => cell.lines.length + (cell.secondary.length ? cell.secondary.length + 1 : 0)), 1)
      return { cells, height: Math.max(100, 30 + lineCount * 29) }
    })
    const top = 300, tableTop = top, bodyTop = tableTop + headerHeight
    const height = bodyTop + (bodyRows.length ? bodyRows.reduce((sum, row) => sum + row.height, 0) : 112) + 88
    const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height
    const ctx = canvas.getContext('2d'); ctx.fillStyle = '#edf3f8'; ctx.fillRect(0, 0, width, height)
    ctx.fillStyle = '#d60978'; ctx.fillRect(0, 0, width * .25, 10); ctx.fillStyle = '#06a6c9'; ctx.fillRect(width * .25, 0, width * .25, 10); ctx.fillStyle = '#16a05d'; ctx.fillRect(width * .5, 0, width * .25, 10); ctx.fillStyle = '#f4c400'; ctx.fillRect(width * .75, 0, width * .25, 10)
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 10, width, top - 10)
    ctx.fillStyle = '#183b76'; ctx.font = '800 43px Arial'; ctx.fillText('PLAN MENSUAL DE CAPACITACIONES', 410, 91)
    ctx.fillStyle = '#63728a'; ctx.font = '600 30px Arial'; ctx.fillText(periodInfo(plan).title, 410, 139)
    ctx.fillStyle = '#d60978'; ctx.font = '700 23px Arial'; ctx.fillText(`${delegationTitle(plan.delegation)} ${String(plan.delegation || '').toLocaleUpperCase('es-NI')}`, 410, 183)
    ctx.fillStyle = '#74849b'; ctx.font = '700 16px Arial'; ctx.fillText('GENERADO DESDE SAT · INTUR', width - 360, 222)
    const boxY = 52, boxW = 275, boxH = 88
    ;[[width - 640, 'ACTIVIDADES', rows.length.toLocaleString('es-NI'), '#e5f5ed', '#16834a'], [width - 345, 'PROYECCIÓN TOTAL', `${totalParticipants.toLocaleString('es-NI')} protagonistas`, '#e6f5fa', '#0785ad']].forEach(([x, label, value, background, color]) => {
      ctx.fillStyle = background; ctx.beginPath(); ctx.roundRect(x, boxY, boxW, boxH, 18); ctx.fill()
      ctx.fillStyle = color; ctx.font = '800 15px Arial'; ctx.fillText(label, x + 20, boxY + 30)
      ctx.fillStyle = '#183b76'; ctx.font = '700 23px Arial'; ctx.fillText(value, x + 20, boxY + 64, boxW - 36)
    })
    try {
      const response = await fetch('assets/intur-header.jpg')
      if (response.ok) {
        const logo = new Image(), logoUrl = URL.createObjectURL(await response.blob())
        await new Promise((resolve, reject) => { logo.onload = resolve; logo.onerror = reject; logo.src = logoUrl })
        const scale = Math.min(310 / logo.width, 116 / logo.height)
        ctx.drawImage(logo, 55, 65, logo.width * scale, logo.height * scale); URL.revokeObjectURL(logoUrl)
      }
    } catch (_) { ctx.fillStyle = '#d60978'; ctx.font = '800 30px Arial'; ctx.fillText('INTUR', 70, 116) }
    ctx.fillStyle = '#1b3d76'; ctx.beginPath(); ctx.roundRect(margin, tableTop, tableWidth, headerHeight, [18, 18, 0, 0]); ctx.fill()
    let x = margin
    columns.forEach(column => { ctx.fillStyle = '#fff'; ctx.font = '800 16px Arial'; ctx.fillText(column.title, x + 15, tableTop + 44, column.width - 24); x += column.width })
    const palette = [
      { stripe: '#f0bf00', background: '#fffdf1' }, { stripe: '#d60978', background: '#fff3f8' },
      { stripe: '#06a6c9', background: '#eef9fc' }, { stripe: '#8052b8', background: '#f7f3fb' },
    ]
    let y = bodyTop
    if (!bodyRows.length) {
      ctx.fillStyle = '#fff'; ctx.fillRect(margin, y, tableWidth, 112); ctx.fillStyle = '#526780'; ctx.font = '600 24px Arial'; ctx.fillText('No se registraron capacitaciones para este plan.', margin + 26, y + 64)
    }
    bodyRows.forEach((row, rowIndex) => {
      const colors = palette[Math.floor((Number(String(rows[rowIndex].date || '').slice(-2)) - 1) / 7) % palette.length] || palette[rowIndex % palette.length]
      ctx.fillStyle = colors.background; ctx.fillRect(margin, y, tableWidth, row.height)
      ctx.fillStyle = colors.stripe; ctx.fillRect(margin, y, 8, row.height)
      ctx.strokeStyle = '#dce5ef'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(margin, y + row.height); ctx.lineTo(margin + tableWidth, y + row.height); ctx.stroke()
      let cellX = margin
      row.cells.forEach((cell, cellIndex) => {
        const column = columns[cellIndex], isTopic = cellIndex === 1
        ctx.fillStyle = isTopic ? '#183b76' : '#465a73'; ctx.font = isTopic ? '700 25px Arial' : '600 22px Arial'
        let textY = y + 32
        cell.lines.forEach(line => { ctx.fillText(line, cellX + 18, textY, column.width - 32); textY += 29 })
        if (cell.secondary.length) {
          textY += 2; ctx.fillStyle = '#718198'; ctx.font = '400 17px Arial'
          cell.secondary.forEach(line => { ctx.fillText(line, cellX + 18, textY, column.width - 32); textY += 22 })
        }
        cellX += column.width
      })
      y += row.height
    })
    ctx.fillStyle = '#64758e'; ctx.font = '600 16px Arial'; ctx.fillText('Acompañamiento Técnico · INTUR Nicaragua', margin + 4, height - 30)
    return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('El navegador no pudo crear la imagen PNG.')), 'image/png'))
  }
  const field = (label, value) => value === undefined || value === null || String(value).trim() === '' ? '' : `<w:p><w:pPr><w:spacing w:after="80"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>${xml(label)}: </w:t></w:r><w:r><w:t xml:space="preserve">${xml(value)}</w:t></w:r></w:p>`
  const docx = async plan => {
    const month = periodInfo(plan)
    let logoBytes = null
    try { const response = await fetch('assets/intur-header.jpg'); if (!response.ok) throw new Error('Recurso institucional no disponible'); logoBytes = new Uint8Array(await response.arrayBuffer()) } catch (_) { /* La descarga mantiene el formato aun si el recurso no está disponible. */ }
    const rows = activities(plan); let previousDate = ''
    const content = rows.map((item, index) => {
      const dateHeading = item.date !== previousDate ? `<w:p><w:pPr><w:spacing w:before="220" w:after="120"/><w:rPr><w:b/><w:u w:val="single"/></w:rPr></w:pPr><w:r><w:rPr><w:b/><w:u w:val="single"/></w:rPr><w:t>${xml(dateLabel(item.date).toUpperCase())}</w:t></w:r></w:p>` : ''
      previousDate = item.date
      const observation = [item.additionalDates, item.observations].filter(value => String(value || '').trim()).join('. ')
      return `${dateHeading}<w:p><w:pPr><w:keepNext/><w:spacing w:before="100" w:after="100"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>${index + 1}. ${xml(item.topic || 'Capacitación sin tema')}</w:t></w:r></w:p>${plan.complete ? field('Departamento o región', item.delegation || plan.delegation) : ''}${field('Municipio', item.municipality)}${field('Hora', timeRange(item))}${field('Lugar', item.location)}${field('Institución que imparte', item.trainingProvider)}${item.ddtFacilitator ? field('Facilitador/a INTUR CENTRAL', item.ddtFacilitator) : ''}${field('Participan', item.participatingInstitutions)}${field('Proyección de participantes', item.projectedParticipants)}${field('Responsable', item.responsible)}${field('Observación', observation)}`
    }).join('') || '<w:p><w:r><w:t>No se registraron capacitaciones para este plan.</w:t></w:r></w:p>'
    const logo = logoBytes ? '<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:after="140"/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="5486400" cy="925000"/><wp:docPr id="1" name="Encabezado institucional"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="intur-header.jpg"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="5486400" cy="925000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>' : ''
    const unitHeading = plan.complete ? 'DIRECCIÓN DE DESARROLLO TURÍSTICO' : `${delegationTitle(plan.delegation)} ${String(plan.delegation).toUpperCase()}`
    const departmentHeading = plan.complete ? 'DEPARTAMENTO DE ACOMPAÑAMIENTO TÉCNICO' : ''
    const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>${logo}<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:after="100"/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val="26"/></w:rPr><w:t>INSTITUTO NICARAGÜENSE DE TURISMO</w:t></w:r></w:p><w:p><w:pPr><w:jc w:val="center"/><w:spacing w:after="100"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>${xml(unitHeading)}</w:t></w:r></w:p>${departmentHeading ? `<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:after="100"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>${xml(departmentHeading)}</w:t></w:r></w:p>` : ''}<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:after="360"/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val="24"/></w:rPr><w:t>PLAN MENSUAL DE CAPACITACIONES ${month.upper}</w:t></w:r></w:p>${content}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`
    return zip([
      { name: '[Content_Types].xml', content: `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${logoBytes ? '<Default Extension="jpg" ContentType="image/jpeg"/>' : ''}<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>` },
      { name: '_rels/.rels', content: '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>' },
      { name: 'docProps/core.xml', content: `<?xml version="1.0" encoding="UTF-8"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Plan mensual de capacitaciones ${month.upper}</dc:title><dc:creator>INTUR</dc:creator></cp:coreProperties>` },
      { name: 'word/document.xml', content: documentXml }, { name: 'word/_rels/document.xml.rels', content: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${logoBytes ? '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/intur-header.jpg"/>' : ''}</Relationships>` }, ...(logoBytes ? [{ name: 'word/media/intur-header.jpg', content: logoBytes }] : [])
    ])
  }
  const templateParagraph = (text, { center = false, bold = false, underline = false, keepNext = false, before = 0, after = 0 } = {}) => `<w:p><w:pPr>${keepNext ? '<w:keepNext/>' : ''}<w:keepLines/><w:spacing w:before="${before}" w:after="${after}" w:line="240" w:lineRule="auto"/>${center ? '<w:jc w:val="center"/>' : ''}</w:pPr><w:r><w:rPr>${bold ? '<w:b/>' : ''}<w:sz w:val="22"/>${underline ? '<w:u w:val="single"/>' : ''}</w:rPr><w:t>${xml(text)}</w:t></w:r></w:p>`
  const templateField = (label, value, keepNext = true) => value === undefined || value === null || String(value).trim() === '' ? '' : `<w:p><w:pPr>${keepNext ? '<w:keepNext/>' : ''}<w:keepLines/><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val="22"/></w:rPr><w:t>${xml(label)}:</w:t></w:r><w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t xml:space="preserve"> ${xml(value)}</w:t></w:r></w:p>`
  const templateBlank = () => '<w:p><w:pPr><w:keepLines/><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:p>'
  const normalizedTemplateValue = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('es-NI').replace(/[^a-z0-9]+/g, ' ').trim()
  const templateDateLabel = value => {
    const [year, month, day] = String(value || '').split('-').map(Number)
    if (!year || !month || !day) return 'Fecha pendiente de confirmar'
    const date = new Date(year, month - 1, day)
    const weekday = new Intl.DateTimeFormat('es-NI', { weekday: 'long' }).format(date)
    const monthName = new Intl.DateTimeFormat('es-NI', { month: 'long' }).format(date)
    return `${weekday[0].toLocaleUpperCase('es-NI')}${weekday.slice(1)} ${day} de ${monthName} de ${year}`
  }
  const templateTime = formatTime12
  const templateSchedule = item => [templateTime(item.startTime), templateTime(item.endTime)].filter(Boolean).join(' – ')
  const templateLocation = item => {
    const location = String(item.location || '').trim()
    const municipality = String(item.municipality || '').trim()
    if (!location) return municipality
    const locationWords = ` ${normalizedTemplateValue(location)} `
    const municipalityWords = ` ${normalizedTemplateValue(municipality)} `
    if (!municipality || locationWords.includes(municipalityWords)) return location
    return `${location}, ${municipality}`
  }
  const templateResponsibility = item => {
    const responsible = String(item.responsible || '').trim()
    const provider = String(item.trainingProvider || '').trim()
    const facilitator = String(item.ddtFacilitator || '').trim()
    const normalizedResponsible = normalizedTemplateValue(responsible)
    const normalizedProvider = normalizedTemplateValue(provider)
    const isCentralProvider = normalizedProvider === 'intur central'
    const genericInturResponsible = ['intur', 'intur central'].includes(normalizedResponsible)
    if (isCentralProvider && facilitator) return facilitator
    if (normalizedProvider === 'setec') {
      const venueInstitution = String(item.location || '').match(/\b(?:CUR|UNAN)\s+[\p{L}\p{M}]+(?:\s+[\p{L}\p{M}]+)?/iu)?.[0]?.trim()
      const responsibleInstitution = genericInturResponsible ? '' : responsible.replace(/^INTUR\s*[-–—:]\s*/iu, '').trim()
      const institution = venueInstitution || responsibleInstitution
      if (institution) return normalizedTemplateValue(institution).includes('setec') ? institution : `${institution} (SETEC)`
      if (genericInturResponsible) return provider
    }
    const primary = !isCentralProvider && genericInturResponsible && provider ? provider : responsible || provider || facilitator
    if (!primary) return ''
    const details = []
    if (provider && !isCentralProvider && normalizedProvider !== normalizedTemplateValue(primary)) details.push(`imparte ${provider}`)
    if (facilitator && normalizedTemplateValue(facilitator) !== normalizedTemplateValue(primary)) details.push(`facilitador/a ${facilitator}`)
    return details.length ? `${primary} (${details.join('; ')})` : primary
  }
  const templateProjection = value => {
    const count = Number(value)
    return Number.isFinite(count) && count > 0 ? `${count.toLocaleString('es-NI')} personas` : String(value || '').trim()
  }
  const docxFromTemplate = async plan => {
    const month = periodInfo(plan)
    if (!window.PizZip) throw new Error('No se pudo cargar la plantilla institucional de Word.')
    const templatePath = plan.complete ? 'assets/plantilla-plan-ejemplo.docx' : 'assets/plantilla-sat-mensual.docx'
    const response = await fetch(templatePath)
    if (!response.ok) throw new Error(plan.complete ? 'No se encontró la plantilla del plan ejemplo de Word.' : 'No se encontró la plantilla institucional de Word.')
    const zip = new window.PizZip(await response.arrayBuffer())
    const original = zip.file('word/document.xml').asText()
    const bodyStart = original.indexOf('<w:body>')
    const bodyEnd = original.lastIndexOf('</w:body>')
    if (bodyStart < 0 || bodyEnd < 0) throw new Error('La plantilla institucional no contiene un cuerpo editable.')
    const existingBody = original.slice(bodyStart + '<w:body>'.length, bodyEnd)
    const sectionStart = existingBody.lastIndexOf('<w:sectPr')
    if (sectionStart < 0) throw new Error('La plantilla institucional no contiene su configuración de página.')
    const section = existingBody.slice(sectionStart)
    const rows = activities(plan)
    let replacementBody = ''
    if (plan.complete) {
      const paragraphTemplates = [...existingBody.matchAll(/<w:p\b[\s\S]*?<\/w:p>/g)].map(match => match[0])
      const sampleParagraph = (predicate, label) => {
        const paragraph = paragraphTemplates.find(candidate => predicate(paragraphText(candidate).trim()))
        if (!paragraph) throw new Error(`La plantilla del plan ejemplo no contiene el formato de ${label}.`)
        return paragraph
      }
      const replaceField = (paragraph, label, value) => {
        if (value === undefined || value === null || String(value).trim() === '') return ''
        let textNode = 0
        return paragraph.replace(/(<w:t\b[^>]*>)([\s\S]*?)(<\/w:t>)/g, (_, open, _current, close) => {
          const index = textNode++
          if (index === 0) return `${open}${xml(`${label}:`)}${close}`
          if (index === 1) return `${open}${xml(` ${value}`)}${close}`
          return `${open}${close}`
        })
      }
      const cloneParagraph = (paragraph, value) => replaceParagraphText(paragraph, value)
      const directionHeading = sampleParagraph(text => text === 'DIRECCIÓN DE DESARROLLO TURÍSTICO', 'Dirección de Desarrollo Turístico')
      const departmentHeading = sampleParagraph(text => text === 'DEPARTAMENTO DE ACOMPAÑAMIENTO TÉCNICO', 'Departamento de Acompañamiento Técnico')
      const titleHeading = sampleParagraph(text => text.startsWith('PLAN MENSUAL DE CAPACITACIONES '), 'título mensual')
      const dateHeading = sampleParagraph(text => /^(Lunes|Martes|Miércoles|Jueves|Viernes|Sábado|Domingo)\s+\d{1,2} de /i.test(text), 'fecha')
      const activityHeading = sampleParagraph(text => /^\d+\.\s/.test(text), 'título de actividad')
      const blankIndex = paragraphTemplates.findIndex(paragraph => !paragraphText(paragraph).trim())
      if (blankIndex < 0) throw new Error('La plantilla del plan ejemplo no contiene el espaciado entre actividades.')
      const blankParagraph = paragraphTemplates[blankIndex]
      const fieldTemplates = Object.fromEntries(['Departamento', 'Hora', 'Lugar', 'Participan', 'Proyección de Participantes', 'Responsable', 'Observación'].map(label => [label, sampleParagraph(text => text.startsWith(`${label}:`), `campo ${label}`)]))
      let previousDate = ''
      const content = rows.map((item, index) => {
        const date = String(item.date || '')
        const dateBlock = date !== previousDate ? cloneParagraph(dateHeading, templateDateLabel(date)) : ''
        previousDate = date
        const observation = [item.additionalDates, item.observations].filter(value => String(value || '').trim()).join('. ')
        const heading = cloneParagraph(activityHeading, `${index + 1}. ${item.topic || 'Capacitación sin tema'}`)
        const fields = [
          replaceField(fieldTemplates.Departamento, 'Departamento', item.delegation || plan.delegation),
          replaceField(fieldTemplates.Hora, 'Hora', templateSchedule(item)),
          replaceField(fieldTemplates.Lugar, 'Lugar', templateLocation(item)),
          replaceField(fieldTemplates.Participan, 'Participan', item.participatingInstitutions),
          replaceField(fieldTemplates['Proyección de Participantes'], 'Proyección de Participantes', templateProjection(item.projectedParticipants)),
          replaceField(fieldTemplates.Responsable, 'Responsable', templateResponsibility(item)),
          replaceField(fieldTemplates.Observación, 'Observación', observation),
        ].join('')
        return `${dateBlock}${heading}${fields}${blankParagraph}`
      }).join('') || templateParagraph('No se registraron capacitaciones para este plan.', { before: 60 })
      replacementBody = `${cloneParagraph(directionHeading, 'DIRECCIÓN DE DESARROLLO TURÍSTICO')}${cloneParagraph(departmentHeading, 'DEPARTAMENTO DE ACOMPAÑAMIENTO TÉCNICO')}${cloneParagraph(titleHeading, `PLAN MENSUAL DE CAPACITACIONES ${month.upper}`)}${content}${section}`
    } else {
      let previousDate = ''
      const content = rows.map((item, index) => {
        const date = String(item.date || '')
        const dateHeading = date !== previousDate ? templateParagraph(dateLabel(date), { bold: true, underline: true, keepNext: true, before: 60, after: 40 }) : ''
        previousDate = date
        const observation = [item.additionalDates, item.observations].filter(value => String(value || '').trim()).join('. ')
        return `${dateHeading}${templateParagraph(`${item.globalNumber || index + 1}. ${item.topic || 'Capacitación sin tema'}`, { bold: true, keepNext: true, before: dateHeading ? 0 : 60, after: 40 })}${templateField('Municipio', item.municipality)}${templateField('Hora', timeRange(item))}${templateField('Lugar', item.location)}${templateField('Institución que imparte', item.trainingProvider)}${templateField('Facilitador/a INTUR CENTRAL', item.ddtFacilitator)}${templateField('Participan', item.participatingInstitutions)}${templateField('Proyección de participantes', item.projectedParticipants)}${templateField('Responsable', item.responsible)}${templateField('Observación', observation, false)}${templateBlank()}`
      }).join('') || templateParagraph('No se registraron capacitaciones para este plan.', { before: 60 })
      const unitHeading = `${delegationTitle(plan.delegation)} ${String(plan.delegation || '').toUpperCase()}`
      const headings = `${templateParagraph('INSTITUTO NICARAGÜENSE DE TURISMO', { center: true, bold: true })}${templateParagraph(unitHeading, { center: true, bold: true })}`
      replacementBody = `${headings}${templateParagraph(`PLAN MENSUAL DE CAPACITACIONES ${month.upper}`, { center: true, bold: true, underline: true })}${content}${section}`
    }
    zip.file('word/document.xml', `${original.slice(0, bodyStart + '<w:body>'.length)}${replacementBody}</w:body>${original.slice(bodyEnd + '</w:body>'.length)}`)
    return zip.generate({ type: 'uint8array', compression: 'DEFLATE' })
  }
  const decodeXmlText = value => String(value || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
  const paragraphText = paragraph => [...paragraph.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)].map(match => decodeXmlText(match[1])).join('')
  const replaceParagraphText = (paragraph, value) => {
    let index = 0
    return paragraph.replace(/(<w:t\b[^>]*>)([\s\S]*?)(<\/w:t>)/g, (_, open, _current, close) => `${open}${index++ === 0 ? xml(value) : ''}${close}`)
  }
  const cancellationExportModule = (() => {
  const cancellationReport = async ({ rows, month }) => {
    if (!window.PizZip) throw new Error('No se pudo cargar la plantilla institucional de Word.')
    const response = await fetch('assets/plantilla-sat-mensual.docx')
    if (!response.ok) throw new Error('No se encontró la plantilla institucional de Word.')
    const zipFile = new window.PizZip(await response.arrayBuffer())
    const original = zipFile.file('word/document.xml').asText()
    const bodyStart = original.indexOf('<w:body>'); const bodyEnd = original.lastIndexOf('</w:body>')
    if (bodyStart < 0 || bodyEnd < 0) throw new Error('La plantilla institucional no contiene un cuerpo editable.')
    const existingBody = original.slice(bodyStart + 7, bodyEnd); const sectionStart = existingBody.lastIndexOf('<w:sectPr')
    if (sectionStart < 0) throw new Error('La plantilla institucional no contiene su configuración de página.')
    const section = existingBody.slice(sectionStart).replace(/<w:pgSz\b[^>]*\/>/, '<w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/>').replace(/<w:pgMar\b[^>]*\/>/, '<w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720" w:header="360" w:footer="360" w:gutter="0"/>')
    const ordered = [...(rows || [])].filter(item => String(item.status || '').toUpperCase() === 'CANCELADA').sort((a,b) => String(a.date || '').localeCompare(String(b.date || '')) || String(a.delegation || '').localeCompare(String(b.delegation || '')) || String(a.startTime || '').localeCompare(String(b.startTime || '')))
    const reportPeriod = month ? periodInfo({ period: `${month}-01` }).title : 'Todos los meses registrados'
    const heading = templateParagraph('INSTITUTO NICARAGÜENSE DE TURISMO', { center: true, bold: true }) + templateParagraph('DIRECCIÓN DE DESARROLLO TURÍSTICO', { center: true, bold: true }) + templateParagraph(`INFORME DE CAPACITACIONES CANCELADAS${month ? ` · ${periodInfo({ period: `${month}-01` }).upper}` : ''}`, { center: true, bold: true, before: 100, after: 100 })
    const summary = templateParagraph(`Período: ${reportPeriod} · Total: ${ordered.length} cancelaciones`, { before: 80, after: 100 })
    const borders = '<w:tblBorders><w:top w:val="single" w:sz="6" w:color="8FA3B8"/><w:left w:val="single" w:sz="6" w:color="8FA3B8"/><w:bottom w:val="single" w:sz="6" w:color="8FA3B8"/><w:right w:val="single" w:sz="6" w:color="8FA3B8"/><w:insideH w:val="single" w:sz="4" w:color="C5D0DC"/><w:insideV w:val="single" w:sz="4" w:color="C5D0DC"/></w:tblBorders>'
    const widths = [600, 1550, 2200, 1050, 3100, 1500]
    const cellXml = (value, width, header = false) => `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${header ? '<w:shd w:fill="1760B4"/>' : ''}</w:tcPr><w:p><w:pPr><w:spacing w:after="0"/></w:pPr><w:r><w:rPr>${header ? '<w:b/><w:color w:val="FFFFFF"/>' : ''}<w:sz w:val="16"/></w:rPr><w:t xml:space="preserve">${xml(value)}</w:t></w:r></w:p></w:tc>`
    const tableRow = (values, header = false) => `<w:tr>${values.map((value,index) => cellXml(value, widths[index], header)).join('')}</w:tr>`
    const headers = ['Nº', 'Delegación', 'Capacitación', 'Fecha / municipio', 'Motivo de cancelación', 'Cancelada / responsable']
    const dataRows = ordered.map((item,index) => tableRow([String(index + 1), item.delegation || '—', item.topic || 'Sin tema', `${dateLabel(item.date)}${item.municipality ? `\n${item.municipality}` : ''}`, item.cancellationReason || 'Sin motivo registrado', `${item.cancelledAt ? new Intl.DateTimeFormat('es-NI',{dateStyle:'short',timeStyle:'short'}).format(new Date(item.cancelledAt)) : 'Sin fecha'}${item.cancelledBy ? `\n${item.cancelledBy}` : ''}`]))
    const table = ordered.length ? `<w:tbl><w:tblPr><w:tblW w:w="10000" w:type="dxa"/><w:tblLayout w:type="fixed"/>${borders}</w:tblPr><w:tblGrid>${widths.map(width => `<w:gridCol w:w="${width}"/>`).join('')}</w:tblGrid>${tableRow(headers, true)}${dataRows.join('')}</w:tbl>` : templateParagraph('No se registran capacitaciones canceladas para el período seleccionado.', { before: 120 })
    zipFile.file('word/document.xml', `${original.slice(0, bodyStart + 8)}${heading}${summary}${table}${section}</w:body>${original.slice(bodyEnd + 9)}`)
    const label = month ? 'NOVIEMBRE_2026' : 'TODOS_LOS_MESES'
    download(zipFile.generate({ type: 'uint8array', compression: 'DEFLATE' }), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', `INFORME_CAPACITACIONES_CANCELADAS_${label}.docx`)
  }
  const col = index => { let out = ''; for (let value = index; value > 0; value = Math.floor((value - 1) / 26)) out = String.fromCharCode(65 + ((value - 1) % 26)) + out; return out }
  const cell = (ref, value, style = 0, number = false) => number ? `<c r="${ref}" s="${style}"><v>${Number(value) || 0}</v></c>` : `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(value ?? '')}</t></is></c>`
  const xlsx = plan => {
    const month = periodInfo(plan)
    const headers = ['Nº', 'Departamento o región', 'Municipio', 'Nombre de la capacitación', 'Fecha', 'Hora', 'Duración', 'Lugar', 'Institución que imparte', 'Grupo meta o participantes', 'Proyección de participantes', 'Hombres', 'Mujeres', 'Observaciones']
    const data = activities(plan); const width = [7,25,19,42,18,16,16,30,27,31,18,12,12,36]
    const rows = [`<row r="1" ht="25" customHeight="1">${cell('A1','INSTITUTO NICARAGÜENSE DE TURISMO',1)}</row>`,`<row r="2" ht="22" customHeight="1">${cell('A2',`${delegationTitle(plan.delegation)} ${String(plan.delegation || '').toUpperCase()}`,1)}</row>`,`<row r="3" ht="24" customHeight="1">${cell('A3',`PLAN MENSUAL DE CAPACITACIONES ${month.upper}`,1)}</row>`,'<row r="4"/>',`<row r="5" ht="38" customHeight="1">${headers.map((h,i)=>cell(`${col(i+1)}5`,h,2)).join('')}</row>`,...data.map((item,rowIndex)=>{const r=rowIndex+6;const values=[rowIndex+1,plan.delegation,item.municipality,item.topic,item.date,timeRange(item),item.additionalDates||'',item.location,item.trainingProvider,item.participatingInstitutions,item.projectedParticipants,item.hombres??'',item.mujeres??'',item.observations||''];return `<row r="${r}" ht="44" customHeight="1">${values.map((value,i)=>cell(`${col(i+1)}${r}`,value,i===0?4:3,i===0||i===10||(i>10&&value!==''))).join('')}</row>`})]
    const endRow=Math.max(6,data.length+5)
    const sheet=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetViews><sheetView workbookViewId="0"><pane ySplit="5" topLeftCell="A6" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="18"/><cols>${width.map((w,i)=>`<col min="${i+1}" max="${i+1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${rows.join('')}</sheetData><mergeCells count="3"><mergeCell ref="A1:N1"/><mergeCell ref="A2:N2"/><mergeCell ref="A3:N3"/></mergeCells><autoFilter ref="A5:N${endRow}"/><pageMargins left="0.35" right="0.35" top="0.55" bottom="0.55" header="0.2" footer="0.2"/></worksheet>`
    return zip([
      {name:'[Content_Types].xml',content:'<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'},
      {name:'_rels/.rels',content:'<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'},
      {name:'xl/workbook.xml',content:'<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Plan mensual" sheetId="1" r:id="rId1"/></sheets></workbook>'},
      {name:'xl/_rels/workbook.xml.rels',content:'<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'},
      {name:'xl/styles.xml',content:'<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="3"><font><sz val="10"/><name val="Aptos"/></font><font><b/><sz val="12"/><color rgb="FFFFFFFF"/><name val="Aptos"/></font><font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Aptos"/></font></fonts><fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF152D6B"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FF176FBA"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="2"><border><left/><right/><top/><bottom/></border><border><left style="thin"><color rgb="FFD9E2EF"/></left><right style="thin"><color rgb="FFD9E2EF"/></right><top style="thin"><color rgb="FFD9E2EF"/></top><bottom style="thin"><color rgb="FFD9E2EF"/></bottom></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="0" fontId="2" fillId="3" borderId="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="1" applyAlignment="1"><alignment horizontal="center" vertical="top" wrapText="1"/></xf></cellXfs></styleSheet>'},
      {name:'xl/worksheets/sheet1.xml',content:sheet}
    ])
  }
  return cancellationReport
  })()
  const replaceFieldValue = (paragraph, value, requestedLabel, labelOverride = '') => {
    const nodes = [...paragraph.matchAll(/(<w:t\b[^>]*>)([\s\S]*?)(<\/w:t>)/g)]
    if (nodes.length < 2) throw new Error(`La plantilla no tiene un campo editable para ${requestedLabel}.`)
    const firstText = decodeXmlText(nodes[0][2])
    const colon = firstText.indexOf(':')
    if (colon < 0) throw new Error(`No se pudo reconocer la etiqueta ${requestedLabel} en la plantilla.`)
    const originalLabel = labelOverride || firstText.slice(0, colon + 1)
    const labelSuffix = firstText.slice(colon + 1)
    const valueIndex = nodes.findIndex((node, index) => index > 0 && decodeXmlText(node[2]).trim())
    if (valueIndex < 1) throw new Error(`La plantilla no tiene un valor de muestra para ${requestedLabel}.`)
    const originalValue = decodeXmlText(nodes[valueIndex][2])
    const hasSeparateSpace = nodes.slice(1, valueIndex).some(node => !decodeXmlText(node[2]).trim())
    const leadingValueSpace = /^\s+/.exec(originalValue)?.[0] || ''
    const insertSeparator = !labelSuffix && !hasSeparateSpace && !leadingValueSpace
    const replacements = new Map([[0, `${originalLabel}${labelSuffix || (insertSeparator ? ' ' : '')}`], [valueIndex, `${leadingValueSpace}${value}`]])
    let output = paragraph
    // Replace from right to left so earlier byte offsets remain valid.
    for (let index = nodes.length - 1; index >= 0; index -= 1) {
      const node = nodes[index]
      const replacement = replacements.has(index) ? replacements.get(index) : decodeXmlText(node[2]).trim() ? '' : node[2]
      output = output.slice(0, node.index) + `${node[1]}${xml(replacement)}${node[3]}` + output.slice(node.index + node[0].length)
    }
    return output
  }
  const withoutRenderedBreaks = paragraph => paragraph.replace(/<w:lastRenderedPageBreak\b[^>]*\/?\s*>/g, '')
  const ddtWord = async (activitiesForExport, period) => {
    if (!window.PizZip) throw new Error('No se pudo cargar el lector de la plantilla institucional de Word.')
    if (!Array.isArray(activitiesForExport) || !activitiesForExport.length) throw new Error('No hay capacitaciones asignadas a INTUR CENTRAL para el período seleccionado.')
    const inferredPeriod = String(period || activitiesForExport.find(activity => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(activity.date || '').slice(0, 7)))?.date?.slice(0, 7) || '2026-11')
    const ddtPeriod = periodInfo({ period: inferredPeriod })
    const [ddtYear] = inferredPeriod.split('-')
    const ddtMonthUpper = ddtPeriod.title.split(' ')[0].toLocaleUpperCase('es-NI')
    const response = await fetch('assets/plan-ddt-template.docx')
    if (!response.ok) throw new Error('No se encontró la plantilla oficial del Plan DDT.')
    const zipFile = new window.PizZip(await response.arrayBuffer())
    const documentPath = 'word/document.xml'
    const original = zipFile.file(documentPath)?.asText()
    const bodyMatch = original && /<w:body\b[^>]*>([\s\S]*?)<\/w:body>/.exec(original)
    if (!bodyMatch) throw new Error('La plantilla oficial no contiene un cuerpo de documento editable.')
    const usedParagraphIds = new Set([...original.matchAll(/\bw14:paraId="([A-Fa-f0-9]{8})"/g)].map(match => match[1].toUpperCase()))
    const nextParagraphId = () => {
      let id
      do { id = Math.random().toString(16).slice(2, 10).padEnd(8, '0').toUpperCase() } while (usedParagraphIds.has(id))
      usedParagraphIds.add(id); return id
    }
    const cloneParagraph = paragraph => withoutRenderedBreaks(paragraph).replace(/\bw14:paraId="[^"]+"/g, () => `w14:paraId="${nextParagraphId()}"`)
    const body = bodyMatch[1]
    const paragraphs = [...body.matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)].map(match => match[0])
    const nonempty = paragraphs.map((paragraph, index) => ({ paragraph, index, content: paragraphText(paragraph).trim() })).filter(item => item.content)
    if (nonempty.length < 10) throw new Error('No se reconoció la estructura de la plantilla DDT.')
    const titleTemplates = nonempty.slice(0, 3).map(item => withoutRenderedBreaks(item.paragraph))
    const dateTemplate = nonempty.find(item => /^\p{L}+\s+\d{1,2}\s+de\s+septiembre\s+de\s+2026$/iu.test(item.content))?.paragraph
    const activityTitleTemplate = nonempty.find(item => /^\d+\.\s+/.test(item.content))?.paragraph
    const findField = label => nonempty.find(item => item.content.startsWith(`${label}:`))?.paragraph
    const templates = {
      date: dateTemplate,
      title: activityTitleTemplate,
      department: findField('Departamento'),
      time: findField('Hora'),
      place: findField('Lugar'),
      participants: findField('Participan'),
      projection: findField('Proyección de Participantes'),
      responsible: findField('Responsable'),
      departure: findField('Salida'),
    }
    if (Object.entries(templates).some(([key, value]) => key !== 'departure' && !value)) throw new Error('Faltan párrafos de formato requeridos en la plantilla DDT.')
    const firstActivityEnd = paragraphs.findIndex(paragraph => paragraph === templates.responsible)
    const blankTemplate = paragraphs.slice(firstActivityEnd + 1).find(paragraph => !paragraphText(paragraph).trim()) || '<w:p/>'
    const sectionMatch = /<w:sectPr\b[^>]*>[\s\S]*?<\/w:sectPr>|<w:sectPr\b[^>]*\/>/.exec(body)
    if (!sectionMatch) throw new Error('La plantilla no contiene su configuración original de página.')
    const sorted = [...activitiesForExport].sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')) || String(a.startTime || '').localeCompare(String(b.startTime || '')) || String(a.delegation || '').localeCompare(String(b.delegation || ''), 'es', { sensitivity: 'base' }))
    const byDate = new Map()
    sorted.forEach(activity => {
      const date = String(activity.date || '')
      if (!byDate.has(date)) byDate.set(date, [])
      byDate.get(date).push(activity)
    })
    const title = titleTemplates.map((paragraph, index) => index === 2 ? replaceParagraphText(paragraph, paragraphText(paragraph).replace(/\b(?:ENERO|FEBRERO|MARZO|ABRIL|MAYO|JUNIO|JULIO|AGOSTO|SEPTIEMBRE|OCTUBRE|NOVIEMBRE|DICIEMBRE)\b/iu, ddtMonthUpper).replace(/\b\d{4}\b/g, ddtYear)) : paragraph)
    let fallbackNumber = 0
    const content = [...byDate.entries()].map(([date, dailyActivities]) => {
      const heading = replaceParagraphText(cloneParagraph(templates.date), ddtDateLabel(date))
      const dailyContent = dailyActivities.map(activity => {
        const number = Number.isInteger(Number(activity.globalNumber)) && Number(activity.globalNumber) > 0 ? Number(activity.globalNumber) : ++fallbackNumber
        const topic = String(activity.topic || '').trim() || 'Pendiente de confirmar'
        const titleParagraph = replaceParagraphText(cloneParagraph(templates.title), `${number}. ${topic}`)
        const department = String(activity.delegation || '').trim() || 'Pendiente de confirmar'
        const municipality = String(activity.municipality || '').trim()
        const location = String(activity.location || '').trim()
        const place = municipality && location && !location.toLocaleLowerCase('es-NI').includes(municipality.toLocaleLowerCase('es-NI')) ? `${municipality} — ${location}` : location || municipality || 'Pendiente de confirmar'
        const scheduledTime = [activity.startTime, activity.endTime].filter(value => String(value || '').trim()).map(timeLabel).join(' – ') || 'Pendiente de confirmar'
        const participants = String(activity.participatingInstitutions || '').trim() || 'Pendiente de confirmar'
        const projected = Number(activity.projectedParticipants)
        const projection = Number.isFinite(projected) && projected > 0 ? `${projected.toLocaleString('es-NI')} personas` : 'Pendiente de confirmar'
        const isInturCentral = String(activity.trainingProvider || '').trim().toUpperCase() === 'INTUR CENTRAL'
        const responsible = String((isInturCentral ? activity.ddtFacilitator : activity.responsible) || '').trim() || 'Pendiente de confirmar'
        const observations = [activity.additionalDates ? `Fechas adicionales: ${String(activity.additionalDates).trim()}` : '', String(activity.observations || '').trim()].filter(Boolean).join(' · ')
        const departureValue = String(activity.departureTime || activity.departure || '').trim()
        return [
          titleParagraph,
          replaceFieldValue(cloneParagraph(templates.department), department, 'Departamento'),
          replaceFieldValue(cloneParagraph(templates.time), scheduledTime, 'Hora'),
          replaceFieldValue(cloneParagraph(templates.place), place, 'Lugar'),
          replaceFieldValue(cloneParagraph(templates.participants), participants, 'Participan'),
          replaceFieldValue(cloneParagraph(templates.projection), projection, 'Proyección de Participantes'),
          replaceFieldValue(cloneParagraph(templates.responsible), responsible, 'Responsable'),
          observations ? replaceFieldValue(cloneParagraph(templates.participants), observations, 'Observaciones', 'Observaciones:') : '',
          departureValue && templates.departure ? replaceParagraphText(cloneParagraph(templates.departure), `Salida: ${timeLabel(departureValue)}`) : '',
          cloneParagraph(blankTemplate),
        ].filter(Boolean).join('')
      }).join('')
      return `${heading}${dailyContent}`
    }).join('')
    const replacementBody = `${title.join('')}${cloneParagraph(blankTemplate)}${content}${sectionMatch[0]}`
    const bodyOpenEnd = bodyMatch[0].indexOf('>') + 1
    const newDocument = `${original.slice(0, bodyMatch.index)}${bodyMatch[0].slice(0, bodyOpenEnd)}${replacementBody}</w:body>${original.slice(bodyMatch.index + bodyMatch[0].length)}`
    zipFile.file(documentPath, newDocument)
    download(zipFile.generate({ type: 'uint8array', compression: 'DEFLATE' }), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', `PLAN_DDT_${ddtPeriod.slug}.docx`)
  }
  const columnLetter = index => String.fromCharCode(65 + index)
  const timeLabel = formatTime12
  const scheduleLabel = item => [timeLabel(item.startTime), timeLabel(item.endTime)].filter(Boolean).join(' – ')
  const facilitatorLabel = item => {
    const provider = String(item.trainingProvider || '').trim()
    const normalizedProvider = provider.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase()
    return normalizedProvider === 'INTUR CENTRAL' ? (item.ddtFacilitator || '') : provider
  }
  const dateCell = item => [item.date ? dateLabel(item.date) : '', String(item.additionalDates || '').trim()].filter(Boolean).join('; ')
  const observationCell = item => [
    item.activityType ? `Tipo de actividad: ${item.activityType}` : '',
    item.location ? `Lugar: ${item.location}` : '',
    item.trainingProvider ? `Institución que imparte: ${item.trainingProvider}` : '',
    item.participatingInstitutions ? `Instituciones o actores participantes: ${item.participatingInstitutions}` : '',
    item.responsible ? `Responsable: ${item.responsible}` : '',
    item.observations ? `Observaciones: ${item.observations}` : '',
  ].filter(Boolean).join('; ')
  const verticalMergeRanges = (rows, columnIndex) => {
    const ranges = []; let start = 0
    while (start < rows.length) {
      const value = String(rows[start][columnIndex] || '').trim(); let end = start + 1
      while (value && end < rows.length && String(rows[end][columnIndex] || '').trim() === value) end += 1
      if (value && end - start > 1) {
        ranges.push(`${columnLetter(columnIndex)}${start + 4}:${columnLetter(columnIndex)}${end + 3}`)
        for (let index = start + 1; index < end; index += 1) rows[index][columnIndex] = ''
      }
      start = end
    }
    return ranges
  }
  const templateExcelWorkbook = async plan => {
    if (!window.PizZip) throw new Error('No se pudo cargar el lector de la plantilla Excel.')
    const response = await fetch('assets/plantilla-plan-mensual.xlsx')
    if (!response.ok) throw new Error('No se encontró la plantilla oficial del plan mensual.')
    const zipFile = new window.PizZip(await response.arrayBuffer())
    const sheetPath = 'xl/worksheets/sheet1.xml', workbookPath = 'xl/workbook.xml', stylesPath = 'xl/styles.xml'
    let sheetXml = zipFile.file(sheetPath)?.asText(), workbookXml = zipFile.file(workbookPath)?.asText(), stylesXml = zipFile.file(stylesPath)?.asText()
    if (!sheetXml || !workbookXml || !stylesXml) throw new Error('La plantilla Excel no contiene la hoja y estilos esperados.')
    const sheetDataMatch = /<sheetData\b[^>]*>([\s\S]*?)<\/sheetData>/.exec(sheetXml)
    if (!sheetDataMatch) throw new Error('La plantilla Excel no contiene la tabla principal.')
    const numberingActivities = [...(plan.activities || [])]
      .filter(item => !item.draft && String(item.date || '').startsWith(`${periodKey(plan)}-`))
    const eligibleActivities = numberingActivities.filter(item => String(item.status || '').toUpperCase() !== 'CANCELADA')
    const chronologicalActivities = [...numberingActivities]
      .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')) || String(a.startTime || '').localeCompare(String(b.startTime || '')) || String(a.delegation || '').localeCompare(String(b.delegation || ''), 'es', { sensitivity: 'base' }))
    const generalPlanNumbers = new Map(chronologicalActivities.map((item, index) => [item, index + 1]))
    const orderedActivities = [...eligibleActivities].sort((a, b) => {
        const delegationOrder = plan.complete
          ? String(a.delegation || '').localeCompare(String(b.delegation || ''), 'es', { sensitivity: 'base' })
          : 0
        return delegationOrder || String(a.date || '').localeCompare(String(b.date || '')) || String(a.startTime || '').localeCompare(String(b.startTime || ''))
      })
    const rows = orderedActivities
      .map((item, index) => [
        plan.ddt && Number.isInteger(item.globalNumber) && item.globalNumber > 0 ? item.globalNumber : plan.complete ? generalPlanNumbers.get(item) : index + 1, String(item.delegation || plan.delegation || '').toUpperCase(), item.municipality || '', item.topic || '', scheduleLabel(item), '', '', '', '', '', dateCell(item),
        item.projectedParticipants === '' || item.projectedParticipants == null || !Number.isFinite(Number(item.projectedParticipants)) ? '' : Number(item.projectedParticipants), facilitatorLabel(item), observationCell(item),
      ])
    if (!rows.length) throw new Error(`No hay capacitaciones guardadas en Supabase para ${periodInfo(plan).title}.`)
    const sourceRows = sheetDataMatch[1]
    const templateRow = /<row\b[^>]*\br="4"[^>]*>[\s\S]*?<\/row>/.exec(sourceRows)?.[0]
    if (!templateRow) throw new Error('No se pudo encontrar la fila de formato en la plantilla.')
    const rowAttributes = /<row\b([^>]*)>/.exec(templateRow)?.[1] || ''
    const borderCollection = /<borders\b[^>]*>([\s\S]*?)<\/borders>/.exec(stylesXml)
    const cellXfsCollection = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(stylesXml)
    if (!borderCollection || !cellXfsCollection) throw new Error('No se pudieron leer los bordes de la plantilla Excel.')
    const borders = borderCollection[1].match(/<border\b[^>]*>[\s\S]*?<\/border>/g) || []
    const cellStyles = cellXfsCollection[1].match(/<xf\b[^>]*\/>|<xf\b[^>]*>[\s\S]*?<\/xf>/g) || []
    const gridBorderId = borders.findIndex(border => ['left', 'right', 'top', 'bottom'].every(side => new RegExp(`<${side}\\b[^>]*\\bstyle=`).test(border)))
    if (gridBorderId < 0 || !cellStyles.length) throw new Error('La plantilla no define un borde completo para la tabla.')
    const addedStyles = []
    const ensureGridStyle = styleId => {
      const style = cellStyles[Number(styleId)]
      if (!style) throw new Error('No se encontró el estilo de una columna de la tabla.')
      const borderId = Number(/\bborderId="(\d+)"/.exec(style)?.[1] || 0)
      const currentBorder = borders[borderId] || ''
      if (['left', 'right', 'top', 'bottom'].every(side => new RegExp(`<${side}\\b[^>]*\\bstyle=`).test(currentBorder))) return String(styleId)
      const updatedStyle = style.replace(/<xf\b([^>]*?)(\/?)>/, (_, attributes, selfClosing) => {
        let nextAttributes = attributes.replace(/\bborderId="\d+"/, `borderId="${gridBorderId}"`).replace(/\s+\/$/, '')
        if (!/\bborderId=/.test(nextAttributes)) nextAttributes += ` borderId="${gridBorderId}"`
        if (!/\bapplyBorder=/.test(nextAttributes)) nextAttributes += ' applyBorder="1"'
        return `<xf${nextAttributes}${selfClosing}>`
      })
      const nextId = cellStyles.length + addedStyles.length
      addedStyles.push(updatedStyle)
      return String(nextId)
    }
    const styles = {}
    for (let index = 0; index < 14; index += 1) {
      const col = columnLetter(index)
      const cellMatch = new RegExp(`<c\\b([^>]*\\br="${col}4"[^>]*)\\s*/?>`).exec(templateRow)
      if (!cellMatch) throw new Error(`La plantilla no contiene el estilo de la columna ${col}.`)
      styles[col] = ensureGridStyle(/\bs="(\d+)"/.exec(cellMatch[1])?.[1] || '0')
    }
    const headerRows = [...sourceRows.matchAll(/<row\b[^>]*\br="([123])"[^>]*>[\s\S]*?<\/row>/g)].map(match => match[0])
    if (headerRows.length !== 3) throw new Error('La plantilla no contiene sus tres filas de encabezado.')
    const month = periodInfo(plan)
    const setCell = (row, reference, value) => row.replace(new RegExp(`(<c\\b[^>]*\\br="${reference}"[^>]*>)[\\s\\S]*?(<\\/c>)`), (_, open, close) => `${open}<is><t>${xml(value)}</t></is>${close}`)
    headerRows[0] = setCell(headerRows[0], 'A1', `PLAN DE CAPACITACIÓN A IMPARTIRSE EN EL MES DE ${month.upper}`)
    headerRows[1] = setCell(headerRows[1], 'A2', plan.complete ? 'DEPARTAMENTO: ACOMPAÑAMIENTO TÉCNICO' : `DELEGACIÓN: ${String(plan.delegation || '').toUpperCase()}`)
    const columnHeadings = headerRows.findIndex(row => /<row\b[^>]*\br="3"/.test(row))
    headerRows[columnHeadings] = headerRows[columnHeadings].replace(/<c\b([^>]*\br="E3"[^>]*)>[\s\S]*?<\/c>/, (_, attributes) => `<c${attributes.replace(/\s+t="[^"]*"/, '')} t="inlineStr"><is><t>Horario</t></is></c>`)
    const merges = ['A1:M1', 'A2:M2', ...verticalMergeRanges(rows, 1)]
    const dataRows = rows.map((values, rowIndex) => {
      const rowNumber = rowIndex + 4
      const cells = values.map((value, index) => {
        const col = columnLetter(index), style = styles[col]
        if (typeof value === 'number' && Number.isFinite(value)) return `<c r="${col}${rowNumber}" s="${style}"><v>${value}</v></c>`
        return value === '' || value == null
          ? `<c r="${col}${rowNumber}" s="${style}"/>`
          : `<c r="${col}${rowNumber}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`
      }).join('')
      const attributes = rowAttributes.replace(/\br="4"/, `r="${rowNumber}"`).replace(/\s+hidden="[^"]*"/, '')
      return `<row${attributes}>${cells}</row>`
    })
    const endRow = rows.length + 3
    sheetXml = sheetXml.replace(sheetDataMatch[0], `<sheetData>${headerRows.join('')}${dataRows.join('')}</sheetData>`)
    sheetXml = sheetXml.replace(/<mergeCells\b[^>]*>[\s\S]*?<\/mergeCells>/, `<mergeCells count="${merges.length}">${merges.map(ref => `<mergeCell ref="${ref}"/>`).join('')}</mergeCells>`)
    sheetXml = sheetXml.replace(/(<dimension\b[^>]*\bref=")[^"]+/, `$1A1:N${endRow}`)
    sheetXml = sheetXml.replace(/(<autoFilter\b[^>]*\bref=")[^"]+/, `$1A3:N${endRow}`)
    workbookXml = workbookXml.replace(/(<sheet\b[^>]*\bname=")[^"]+/, `$1${month.sheetName}`)
    workbookXml = workbookXml.replace(/(<definedName\b[^>]*name="_xlnm\._FilterDatabase"[^>]*>)[\s\S]*?(<\/definedName>)/, (_, open, close) => `${open}'${month.sheetName}'!$A$3:$N$${endRow}${close}`)
    if (addedStyles.length) {
      stylesXml = stylesXml.replace(/(<cellXfs\b[^>]*\bcount=")(\d+)(")/, (_, open, count, close) => `${open}${Number(count) + addedStyles.length}${close}`)
      stylesXml = stylesXml.replace('</cellXfs>', `${addedStyles.join('')}</cellXfs>`)
      zipFile.file(stylesPath, stylesXml)
    }
    zipFile.file(sheetPath, sheetXml)
    zipFile.file(workbookPath, workbookXml)
    const appPath = 'docProps/app.xml', appXml = zipFile.file(appPath)?.asText()
    if (appXml) zipFile.file(appPath, appXml.replace(/PLAN [^<]+?(?=<\/vt:lpstr>)/g, month.sheetName))
    const corePath = 'docProps/core.xml', coreXml = zipFile.file(corePath)?.asText()
    if (coreXml) zipFile.file(corePath, coreXml.replace(/<dc:creator>[\s\S]*?<\/dc:creator>/, '<dc:creator>INTUR</dc:creator>').replace(/<cp:lastModifiedBy>[\s\S]*?<\/cp:lastModifiedBy>/, '<cp:lastModifiedBy>INTUR</cp:lastModifiedBy>'))
    return zipFile.generate({ type: 'uint8array', compression: 'DEFLATE' })
  }
  const completePlan = rows => {
    const allActivities = rows.flatMap(row => (row.activities || []).filter(item => !item.draft).map(item => ({ ...item, delegation: row.delegation })))
    const chronology = [...allActivities].sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')) || String(a.startTime || '').localeCompare(String(b.startTime || '')) || String(a.delegation || '').localeCompare(String(b.delegation || ''), 'es', { sensitivity: 'base' }))
    const numbers = new Map(chronology.map((item, index) => [item.id, index + 1]))
    const activities = allActivities.map(item => ({ ...item, globalNumber: numbers.get(item.id) })).sort((a, b) => String(a.delegation || '').localeCompare(String(b.delegation || ''), 'es', { sensitivity: 'base' }) || String(a.date || '').localeCompare(String(b.date || '')) || String(a.startTime || '').localeCompare(String(b.startTime || '')))
    return { complete: true, period: rows[0]?.period || '2026-11-01', delegation: 'COMPLETO', activities }
  }
  window.SATPlanExports={async word(plan){download(await docxFromTemplate(plan),'application/vnd.openxmlformats-officedocument.wordprocessingml.document',fileName('docx',plan))},async wordComplete(rows){const plan=completePlan(rows);download(await docxFromTemplate(plan),'application/vnd.openxmlformats-officedocument.wordprocessingml.document',fileName('docx',plan))},async ddtWord(activities,period){await ddtWord(activities,period)},async ddtExcel(activities,period){const plan={complete:true,ddt:true,period,delegation:'INTUR CENTRAL',activities};download(await templateExcelWorkbook(plan),'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',`PLAN_DDT_${periodInfo(plan).slug}.xlsx`)},async cancellationReport(report){return cancellationExportModule(report)},async excel(plan){download(await templateExcelWorkbook(plan),'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',fileName('xlsx',plan))},async excelComplete(rows){const plan=completePlan(rows);download(await templateExcelWorkbook(plan),'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',fileName('xlsx',plan))},async image(plan){download(await monthlyPlanImage(plan),'image/png',fileName('png',plan))}}
})()
