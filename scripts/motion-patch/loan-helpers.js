// Press a button through to its result without a row exit. The loan page is a record,
// not a worklist: the row stays and its status column carries the dot, so nothing
// disappears from under someone who is reading the history.
async function pressResult(btn,tone,work,after){
  const mates=[...(btn.parentElement?.children||[])].filter(el=>el!==btn&&el.tagName==='BUTTON');
  mates.forEach(el=>el.classList.add('hide'));
  const press=confirmPress(btn);
  try{await work();}catch(err){press.fail();mates.forEach(el=>el.classList.remove('hide'));alert(err.message);return false;}
  await press.settle(tone);
  await after();
  return true;
}
