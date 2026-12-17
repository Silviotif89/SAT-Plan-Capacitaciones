(() => {
  'use strict'
  window.createSatParticipantRoster = function ({canUse,getSession,delegation,defaultMonth,rpc}) {
    const el = id => document.getElementById(id)
    const link=el('satRosterLink'), root=el('satParticipantRoster'), month=el('satRosterMonth'), picker=el('satRosterEvent')
    const editor=el('satRosterEditor'), body=el('satRosterRows'), status=el('satRosterStatus'), detail=el('satRosterDetails')
    const save=el('satRosterSave'), more=el('satRosterMore'), dl=el('satRosterExport')
    const fields=[['name','Nombres y apellidos',150],['document','N° de cédula',35],['sex','Sexo',1],['company','Empresa',120],['position','Cargo',100],['phone','Teléfono',35]]
    const months=['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre']
    const xHeaders=['N°','Nombres y Apellidos','N° de Cedula','Sexo','Empresa','Cargo','Teléfono','Nombre del Taller','Fecha','Departamento','Municipio']
    const dateLabel=new Intl.DateTimeFormat('es-NI',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'})
    const noDataLabel='Seleccioná una capacitación del Plan para abrir su lista.'
    const normId = value => String(value).normalize('NFKC').toUpperCase().replace(/[^\p{L}\p{N}]+/gu,'')
    const fmtDate = raw => /^\d{4}-\d\d-\d\d$/.test(raw) && !Number.isNaN(new Date(raw+'T00:00:00Z').getTime()) ? dateLabel.format(new Date(raw+'T00:00:00Z')) : ''
    let epoch=0, currentSession=null, events=[], current=null, revision=0, dirty=false, blocked=false, waiting=false, exporting=false, previousMonth=1
    function message(value='',error=false){status.textContent=value;status.dataset.error=String(error)}
    function allowed(){return canUse() && !root.hidden && currentSession===getSession()}
    function still(seq,session=currentSession){return seq===epoch && session===currentSession && allowed()}
    function setEditorDisabled(flag){
      body.querySelectorAll('input').forEach(input=>{input.disabled=flag})
      for(const row of body.rows) syncRemove(row,flag)
      save.disabled=flag||blocked;more.disabled=flag
    }
    function setOperation(flag){
      waiting=flag; month.disabled=flag; picker.disabled=flag||events.length===0
      dl.disabled=flag||exporting
    }
    function clearRows(){
      editor.hidden=true;body.replaceChildren();current=null;dirty=false;revision=0;blocked=false
    }
    function reset(){
      ++epoch;currentSession=null;events=[];clearRows();waiting=false;exporting=false
      root.hidden=true;link.hidden=true;link.classList.remove('active');link.removeAttribute('aria-current')
      picker.replaceChildren();detail.textContent=noDataLabel;message();setOperation(false)
    }
    function close(){
      if(root.hidden)return true
      if(waiting && !editor.hidden){message('Esperá a que termine de guardarse la lista.');return false}
      if(dirty&&!window.confirm('Hay cambios sin guardar. ¿Salir de esta lista?'))return false
      reset();updateAccess();return true
    }
    function updateAccess(){link.hidden=!canUse()}
    function guardChange(restore){
      if(!allowed()||waiting||(dirty&&!window.confirm('Hay cambios sin guardar. ¿Salir de esta lista?'))){restore();return false}
      return true
    }
    function rowHasData(row){
      return Boolean(row.dataset.saved || [...row.querySelectorAll('input')].some(input=>input.type==='radio'?input.checked:input.value.trim()))
    }
    function syncRemove(row,flag=waiting){
      const button=row.querySelector('.sat-roster-remove')
      if(button)button.disabled=flag||blocked||!rowHasData(row)
    }
    function clearParticipant(row){
      if(!allowed()||!current||waiting||blocked||!rowHasData(row))return
      for(const input of row.querySelectorAll('input')){
        if(input.type==='radio')input.checked=false
        else input.value=''
      }
      delete row.dataset.saved
      delete row.dataset.error
      dirty=true
      syncRemove(row)
      row.querySelector('input')?.focus()
      message('Participante quitado de la tabla. Guardá la lista para aplicar el cambio.')
    }
    function addRow(p={},existing=false) {
      const n=body.rows.length+1,row=body.insertRow()
      if(existing)row.dataset.saved='true'
      const numberCell=row.insertCell(), controls=document.createElement('div'), remove=document.createElement('button')
      controls.className='sat-roster-row-number'
      remove.type='button';remove.className='sat-roster-remove'
      remove.title='Quitar participante';remove.setAttribute('aria-label','Quitar participante, fila '+n)
      const svg=document.createElementNS('http://www.w3.org/2000/svg','svg')
      svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true')
      const path=document.createElementNS('http://www.w3.org/2000/svg','path')
      path.setAttribute('d','M3 6h18M9 6V3h6v3m4 0-1 14H6L5 6m5 4v6m4-6v6')
      svg.append(path);remove.append(svg);controls.append(document.createTextNode(String(n)),remove);numberCell.append(controls)
      remove.onclick=()=>clearParticipant(row)
      for(const [name,label,length] of fields){
        const td=row.insertCell()
        if(name==='sex'){
          const group=document.createElement('div');group.className='sat-roster-sex';group.setAttribute('role','group');group.setAttribute('aria-label','Sexo, fila '+n)
          for(const [value,title] of [['H','Hombre'],['M','Mujer']]){
            const lab=document.createElement('label'),input=document.createElement('input')
            input.type='radio';input.name='satRosterSex'+n;input.value=value;input.dataset.field=name;input.checked=p.sex===value
            lab.append(input,document.createTextNode(title));group.append(lab)
          }
          td.append(group)
        }else{
          const input=document.createElement('input')
          input.type=name==='phone'?'tel':'text';input.dataset.field=name;input.maxLength=length;input.value=typeof p[name]==='string'?p[name]:''
          input.setAttribute('aria-label',label+', fila '+n);input.autocomplete='off';td.append(input)
        }
      }
      syncRemove(row,false)
      return row
    }
    function paint(rows){
      body.replaceChildren()
      for(let i=0;i<Math.max(50,rows.length);i++)addRow(rows[i],i<rows.length)
      editor.hidden=false;setEditorDisabled(false)
    }
    async function loadEvents(){
      clearRows();events=[];picker.replaceChildren(new Option('Cargando capacitaciones…',''));detail.textContent=noDataLabel
      message('Consultando el Plan de tu delegación…');setOperation(true)
      const seq=++epoch, session=currentSession, m=Number(month.value)
      try {
        const data=await rpc('sat_2027_roster_events',{p_month:m},session.access_token)
        if(!still(seq,session))return
        if(!data||data.delegation!==delegation()||!Array.isArray(data.events))throw Error('No se pudo comprobar tu delegación.')
        events=data.events
        picker.replaceChildren(new Option(events.length?'Seleccioná una capacitación':'Sin capacitaciones vigentes en este mes',''),
          ...events.map(e=>new Option([fmtDate(e.course_date),e.title,e.municipality].filter(Boolean).join(' · '),e.id)))
        message(events.length?'':'No hay capacitaciones vigentes en el Plan para este mes. Revisá Registro del plan.')
      }catch(e){if(still(seq,session)){picker.replaceChildren(new Option('No se pudo cargar',''));message(e.message||'No se pudo consultar el Plan.',true)}}
      finally{if(still(seq,session))setOperation(false)}
    }
    async function selectEvent(eventId){
      clearRows()
      const event=events.find(x=>x.id===eventId)
      if(!event){detail.textContent=noDataLabel;message();return}
      detail.textContent=[event.title,fmtDate(event.course_date),event.municipality].filter(Boolean).join(' · ');message('Abriendo lista…')
      const seq=++epoch, session=currentSession;setOperation(true)
      try{
        const data=await rpc('sat_2027_roster_read',{p_activity_id:event.id},session.access_token)
        if(!still(seq,session))return
        if(!data||!Number.isInteger(data.revision)||!Array.isArray(data.participants))throw Error('La lista no está disponible.')
        current=event;revision=data.revision;paint(data.participants);message(data.participants.length?data.participants.length+' participantes guardados.':'Lista nueva. Podés escribir directamente en la tabla.')
      }catch(e){if(still(seq,session))message(e.message||'No se pudo abrir la lista.',true)}
      finally{if(still(seq,session))setOperation(false)}
    }
    function collect(){
      const errors=[],rows=[],documents=new Set();let focus
      for(const [i,row] of [...body.rows].entries()){
        delete row.dataset.error
        const p={}
        for(const [k] of fields){const selector=k==='sex'?'[data-field="sex"]:checked':'[data-field="'+k+'"]';p[k]=(row.querySelector(selector)?.value??'').trim()}
        if(!fields.some(([k])=>p[k])&&!row.dataset.saved)continue
        let issue=''
        const doc=normId(p.document)
        if(!p.name||!['H','M'].includes(p.sex))issue='completá el nombre y elegí Hombre o Mujer'
        else if(p.document&&!doc)issue='revisá la cédula o dejala vacía'
        else if(doc&&documents.has(doc))issue='la cédula se repite en esta capacitación'
        if(issue){row.dataset.error='true';errors.push('Fila '+(i+1)+': '+issue+'.');focus??=row.querySelector('input');continue}
        if(doc)documents.add(doc)
        rows.push(p)
      }
      return {rows,errors,focus}
    }
    async function saveRows(){
      if(!allowed()||!current||waiting||blocked)return
      const {rows,errors,focus}=collect()
      if(errors.length){message(errors.slice(0,3).join(' ')+(errors.length>3?' Hay '+(errors.length-3)+' filas más marcadas.':''),true);focus?.focus();return}
      if(rows.length===0&&(!dirty||revision===0)){message('Ingresá al menos un participante para guardar.',true);return}
      const seq=++epoch,session=currentSession
      setOperation(true);setEditorDisabled(true);message('Guardando la lista…')
      try{
        const data=await rpc('sat_2027_roster_save',{p_activity_id:current.id,p_revision:revision,p_rows:rows},session.access_token)
        if(!still(seq,session))return
        if(!data||!Number.isInteger(data.revision)||data.count!==rows.length)throw Error('No pude confirmar el guardado.')
        revision=data.revision;dirty=false;paint(rows);message(data.count===0?'Lista guardada sin participantes.':data.count===1?'1 participante guardado.':data.count+' participantes guardados.')
      }catch(e){if(still(seq,session)){blocked=e.code==='40001'||/lista cambió/i.test(e.message||'');message(e.message||'No se guardó la lista. Tus datos siguen en pantalla.',true)}}
      finally{if(still(seq,session)){setOperation(false);setEditorDisabled(false)}}
    }
    function makeWorkbook(workshops){
      const xlsx=window.XLSX, out=xlsx.utils.book_new()
      const toRows=events=>events.flatMap(e=>e.participants.map(p=>[p.name,p.document,p.sex==='H'?'M':p.sex==='M'?'F':'',p.company,p.position,p.phone,e.title,Date.parse(e.date+'T00:00:00Z')/86400000+25569,e.department,e.municipality]))
      function sheet(list,name){
        const rows=toRows(list).map((raw,i)=>[i+1,...raw]), ws=xlsx.utils.aoa_to_sheet([xHeaders,...rows])
        ws['!cols']=[6,31,20,9,23,22,17,46,15,17,21].map(wch=>({wch}))
        ws['!autofilter']={ref:'A1:K'+Math.max(2,rows.length+1)}
        for(let i=0;i<xHeaders.length;i++)ws[xlsx.utils.encode_cell({r:0,c:i})].s={font:{bold:true,color:{rgb:'FFFFFF'}},fill:{fgColor:{rgb:'174766'}}}
        for(let i=2;i<=rows.length+1;i++)if(ws['I'+i])ws['I'+i].z='dd/mm/yyyy'
        xlsx.utils.book_append_sheet(out,ws,name)
      }
      sheet(workshops,'Consolidado 2027')
      months.forEach((title,i)=>{const selection=workshops.filter(e=>Number(e.date.slice(5,7))===i+1);if(selection.length)sheet(selection,title)})
      return out
    }
    async function download(){
      if(!allowed()||waiting||exporting)return
      if(dirty){message('Guardá la lista antes de descargar.',true);return}
      const session=currentSession,seq=epoch
      exporting=true;dl.disabled=true;message('Preparando el Excel anual…')
      try{
        const data=await rpc('sat_2027_roster_annual',{},session.access_token)
        if(!still(seq,session))return
        if(!data||data.delegation!==delegation()||!Array.isArray(data.workshops))throw Error('No se pudo comprobar tu delegación.')
        if(data.workshops.length===0){message('Todavía no hay listas guardadas para descargar.');return}
        if(!window.XLSX)throw Error('No se cargó Excel. Cuando hayas guardado tus cambios, recargá la página.')
        const label=data.delegation.replace(/[^\p{L}\p{N}]+/gu,'_')
        window.XLSX.writeFile(makeWorkbook(data.workshops),'Base_de_Datos_'+label+'_2027.xlsx')
        message('Excel anual descargado.')
      }catch(e){if(still(seq,session))message(e.message||'No se pudo generar el Excel anual.',true)}
      finally{if(session===currentSession){exporting=false;dl.disabled=waiting}}
    }
    month.replaceChildren(...months.map((name,i)=>new Option(name+' 2027',String(i+1))))
    month.onchange=()=>{if(guardChange(()=>{month.value=String(previousMonth)})){previousMonth=Number(month.value);void loadEvents()}}
    picker.onchange=()=>{if(guardChange(()=>{picker.value=current?.id||''}))void selectEvent(picker.value)}
    function onEdit(event){dirty=true;const row=event.target.closest('tr');if(row)syncRemove(row)}
    body.addEventListener('input',onEdit);body.addEventListener('change',onEdit)
    more.onclick=()=>{const n=Math.min(25,500-body.rows.length);if(n<=0){message('La lista admite hasta 500 participantes por capacitación.');return}let first;for(let i=0;i<n;i++){const row=addRow();first??=row}first?.querySelector('input')?.focus()}
    save.onclick=()=>void saveRows();dl.onclick=()=>void download()
    el('satRosterBack').onclick=()=>document.querySelector('.sidebar nav a[href="#delegateView"]')?.click()
    function open(){
      if(!canUse())return
      if(!root.hidden)return
      currentSession=getSession();root.hidden=false;el('satRosterSubtitle').textContent=delegation()+': elegí el mes y una capacitación de tu Plan.'
      previousMonth=defaultMonth();month.value=String(previousMonth)
      el('satRosterTitle').focus({preventScroll:true});root.scrollIntoView({block:'start'});void loadEvents()
    }
    return {open,close,reset,updateAccess,isOpen:()=>!root.hidden}
  }
})()
