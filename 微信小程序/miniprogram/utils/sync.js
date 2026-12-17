const syncInterval = 8000;

function startSync(page) {
  stopSync(page);
  page.syncVisible = true;
  page.load();
  page.syncTimer = setInterval(() => page.load(true),syncInterval);
}

function stopSync(page) {
  page.syncVisible = false;
  // Ignore earlier responses if the page is shown again before a request finishes.
  page.syncGeneration = (page.syncGeneration || 0) + 1;
  page.syncRequest = null;
  clearInterval(page.syncTimer);
}

async function refresh(page,quiet,work) {
  if (page.syncRequest) return page.syncRequest;
  const generation = page.syncGeneration;
  const visible = () => page.syncVisible!==false && page.syncGeneration===generation;
  if (!quiet) page.setData({busy:true,error:''});

  const run = (async()=>{
    try {
      const data = await work();
      if (!visible()) return;
      const snapshot=JSON.stringify(data);
      if (snapshot!==page.syncSnapshot) {
        page.applySnapshot(data);
        page.syncSnapshot=snapshot;
      }
      if (page.data.error) page.setData({error:''});
    } catch (error) {
      if (visible()) {
        const message = error.status===403 || error.status===404 ? error.message :
          quiet ? '数据暂未同步，正在重试' : error.message;
        page.setData({error:message});
        if (page.onSyncAccessLost && [403,404].includes(error.status)) page.onSyncAccessLost();
      }
    } finally {
      if (visible() && page.data.busy) page.setData({busy:false});
    }
  })();
  page.syncRequest=run;
  try { return await run; }
  finally { if (page.syncRequest===run) page.syncRequest=null; }
}

module.exports = { startSync,stopSync,refresh };
