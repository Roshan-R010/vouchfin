const row=button.closest('tr'),siblings=[...(row?.querySelectorAll('.cheque-result')||[])].filter(item=>item!==button);
    siblings.forEach(item=>item.classList.add('hide'));
    const press=confirmPress(button);
    try{
      await post(`/cheques/${button.dataset.id}/result`,{status});
      await press.settle('passed');
      if(row)await collapseRow(row);
      resync();
    }catch(err){press.fail();siblings.forEach(item=>item.classList.remove('hide'));alert(err.message);}});
