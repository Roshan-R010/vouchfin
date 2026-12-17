// Status dot (motion.css). The Installment Details column shows status as a bare dot,
// so colour alone carries the meaning — title + aria-label are mandatory, never drop them.
const dot=(label,tone='')=>`<span class="sdot ${tone}" role="img" title="${esc(label)}" aria-label="${esc(label)}"></span>`;
// Confirm animation (motion.css): the pressed button collapses to a circle, the result
// colour lands, a tick draws and leaves, and the circle stays on as the status dot.
// The spinner runs for exactly as long as the request; the tail after the server answers
// is ~400ms. Marking a stack of cheques must never wait on motion, so each button locks
// itself (pointer-events) instead of blocking the page.
const CONFIRM_TICK='<svg class="confirm-tick" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12.5l5 5L20 7"/></svg>';
function confirmPress(btn){
  const w=btn.offsetWidth,h=btn.offsetHeight;
  btn.style.width=`${w}px`;btn.style.height=`${h}px`;btn.classList.add('is-confirming');
  btn.insertAdjacentHTML('beforeend','<span class="confirm-spinner"></span>');
  void btn.offsetWidth; // commit the start box before transitioning to the circle
  // Both sides are driven explicitly: motion.css clears the pill's min-width/min-height
  // (they would otherwise hold a 72px-wide pill open), so nothing else is keeping the
  // height up and a square is what makes border-radius read as a circle.
  btn.style.width=`${h}px`;btn.style.height=`${h}px`;btn.style.padding='0';btn.style.borderRadius='999px';
  return {
    settle(tone='passed'){return new Promise(done=>{
      const colour=tone==='late'?'var(--status-late)':'var(--status-passed)';
      btn.querySelector('.confirm-spinner')?.remove();
      btn.style.background=colour;btn.style.borderColor=colour;
      if(tone!=='late')btn.insertAdjacentHTML('beforeend',CONFIRM_TICK); // a tick on Late would read as "done"
      setTimeout(()=>{
        btn.querySelector('.confirm-tick')?.classList.add('leaving');
        setTimeout(()=>{btn.style.width='12px';btn.style.height='12px';btn.style.minHeight='0';setTimeout(done,120);},150);
      },tone==='late'?150:300);
    });},
    fail(){btn.classList.remove('is-confirming');btn.querySelector('.confirm-spinner')?.remove();
      for(const k of ['width','height','minHeight','padding','borderRadius','background','borderColor'])btn.style[k]='';}
  };
}
// Row exit. A <tr> cannot animate its own height, so each cell's content is wrapped in a
// .cell-inner on the way out, measured, then driven to zero. Wrapping here rather than in
// every table's markup keeps this to one function.
function collapseRow(row){
  return new Promise(done=>{
    for(const td of row.children)if(!td.firstElementChild?.classList?.contains('cell-inner'))td.innerHTML=`<div class="cell-inner">${td.innerHTML}</div>`;
    const inners=row.querySelectorAll(':scope > td > .cell-inner');
    inners.forEach(d=>d.style.height=`${d.offsetHeight}px`);
    void row.offsetWidth;
    row.classList.add('row-collapsing');
    setTimeout(()=>{row.remove();done();},380);
  });
}
