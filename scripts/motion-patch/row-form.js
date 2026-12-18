// Open a row's date form where the button that opened it was standing, so the next
// click is in the same place instead of a trip to the right of the row. The save button
// comes first in the form for the same reason; the date sits to its right, for the times
// it needs changing.
function openRowForm(box,form){
  box.classList.add('hide');form.classList.remove('hide');
  const save=form.querySelector('button');
  if(save){
    form.style.right='auto';form.style.left=`${box.offsetLeft-save.offsetLeft}px`;
    const wrap=form.closest('.table-wrap'),edge=(wrap||document.documentElement).getBoundingClientRect().right;
    const over=form.getBoundingClientRect().right-edge+8;
    if(over>0)form.style.left=`${parseFloat(form.style.left)-over}px`; // never off the table
    save.focus?.();
  }
  return form;
}
