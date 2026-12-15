(() => {
  'use strict';

  const config = window.CAMPUS_SUPABASE;
  const client = window.supabase?.createClient && config?.url && config?.key
    ? window.supabase.createClient(config.url, config.key)
    : null;
  const list = document.querySelector('#admin-report-list');
  const state = document.querySelector('#admin-page-state');
  const count = document.querySelector('#report-count');
  const filter = document.querySelector('#report-status-filter');
  const toast = document.querySelector('#admin-toast');
  let session = null;
  let isAdmin = false;
  let reports = [];
  let toastTimer;

  const reasons = {
    scam: '사기·부정한 게시물',
    false_information: '허위 정보',
    inappropriate: '부적절한 내용',
    personal_information: '개인정보 노출',
    duplicate: '중복 게시물',
    other: '기타'
  };

  const escapeHTML = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);

  function showToast(message) {
    toast.textContent = message;
    toast.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('is-visible'), 3200);
  }

  function dateLabel(value) {
    if (!value) return '';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat('ko-KR', {
      dateStyle: 'medium', timeStyle: 'short'
    }).format(date);
  }

  function statusLabel(status) {
    return ({ pending: '미확인', reviewing: '확인 중', resolved: '처리 완료' })[status] || status;
  }

  function setAccessState(message) {
    state.textContent = message;
    state.hidden = false;
    list.hidden = true;
    count.textContent = '';
  }

  async function checkAdmin() {
    if (!client) return setAccessState('Supabase 설정을 읽을 수 없어요. 사이트로 돌아가 설정을 확인해 주세요.');
    const { data: sessionData, error: sessionError } = await client.auth.getSession();
    if (sessionError) return setAccessState('로그인 상태를 확인하지 못했어요. 다시 로그인해 주세요.');
    session = sessionData.session;
    if (!session) return setAccessState('관리자 계정으로 로그인한 뒤 이 페이지를 새로고침해 주세요.');

    const { data: profile, error } = await client.from('profiles')
      .select('is_admin').eq('id', session.user.id).maybeSingle();
    if (error) return setAccessState('관리자 권한을 확인하지 못했어요. 데이터베이스 권한을 확인해 주세요.');
    isAdmin = profile?.is_admin === true;
    if (!isAdmin) return setAccessState('이 계정에는 관리자 권한이 없습니다.');

    state.hidden = true;
    list.hidden = false;
    await loadReports();
  }

  async function loadReports() {
    if (!session || !isAdmin) return;
    list.innerHTML = '<p class="my-post-empty">신고를 불러오는 중이에요.</p>';
    const { data, error } = await client.from('reports')
      .select('id,item_id,reason,description,status,created_at')
      .order('created_at', { ascending: false }).limit(300);
    if (error) {
      setAccessState(`신고를 불러오지 못했어요: ${error.message}`);
      return;
    }

    reports = data || [];
    const itemIds = [...new Set(reports.map((report) => report.item_id))];
    const { data: itemRows, error: itemsError } = itemIds.length
      ? await client.from('items').select('id,title,item_type,location,image_url').in('id', itemIds)
      : { data: [], error: null };
    if (itemsError) {
      setAccessState(`대상 게시물을 불러오지 못했어요: ${itemsError.message}`);
      return;
    }

    const items = new Map((itemRows || []).map((item) => [item.id, item]));
    renderReports(items);
  }

  function renderReports(items) {
    const selected = filter.value;
    const visible = reports.filter((report) => selected === 'all' || report.status === selected);
    count.textContent = `신고 ${visible.length}건`;
    if (!visible.length) {
      list.innerHTML = '<p class="my-post-empty">표시할 신고가 없어요.</p>';
      return;
    }

    list.innerHTML = visible.map((report) => {
      const item = items.get(report.item_id);
      const statusActions = `
        ${report.status !== 'reviewing' ? '<button type="button" data-report-status="reviewing">확인 중</button>' : ''}
        ${report.status !== 'resolved' ? '<button type="button" data-report-status="resolved">문제 없음 · 종결</button>' : ''}`;
      const itemActions = item ? `
        <button type="button" data-report-hide>문제 있음 · 비공개</button>
        <button type="button" data-report-delete>악성 게시물 · 삭제</button>` : '';
      const type = item?.item_type === 'lost' ? '분실' : item?.item_type === 'found' ? '습득' : '';
      return `<article class="my-post-card admin-report-card" data-report-id="${escapeHTML(report.id)}">
        <div class="card-top">
          <div class="card-badges"><span class="kind-badge">${escapeHTML(reasons[report.reason] || report.reason)}</span><span class="kind-badge">${escapeHTML(statusLabel(report.status))}</span></div>
          <time class="card-date" datetime="${escapeHTML(report.created_at)}">${escapeHTML(dateLabel(report.created_at))}</time>
        </div>
        <h2 class="card-title">${escapeHTML(item?.title || '삭제된 게시물')}</h2>
        <p class="admin-report-target">${escapeHTML([type, item?.location].filter(Boolean).join(' · ') || '게시물 정보를 찾을 수 없습니다.')}</p>
        <h3 class="admin-report-label">신고 상세 내용</h3>
        <p class="admin-report-detail${report.description ? '' : ' is-empty'}">${escapeHTML(report.description || '상세 설명 없음')}</p>
        <div class="my-post-controls">${statusActions}${itemActions}</div>
      </article>`;
    }).join('');
  }

  async function setReportStatus(reportId, status) {
    if (!isAdmin || !['reviewing', 'resolved'].includes(status)) return;
    const { error } = await client.from('reports').update({ status }).eq('id', reportId);
    if (error) return showToast(`신고 상태를 바꾸지 못했어요: ${error.message}`);
    showToast('신고 상태를 변경했어요.');
    await loadReports();
  }

  function storagePath(imageUrl) {
    if (!imageUrl) return null;
    const marker = '/storage/v1/object/public/campus-item-images/';
    const index = imageUrl.indexOf(marker);
    if (index < 0) return null;
    try { return decodeURIComponent(imageUrl.slice(index + marker.length)); }
    catch (_) { return null; }
  }

  async function actOnReport(reportId, action) {
    if (!isAdmin || !['hide', 'delete'].includes(action)) return;
    const report = reports.find((entry) => entry.id === reportId);
    if (!report) return;
    const { data: item, error: itemError } = await client.from('items')
      .select('id,image_url').eq('id', report.item_id).maybeSingle();
    if (itemError || !item) return showToast('대상 게시물을 찾지 못했어요.');

    if (action === 'delete' && !window.confirm('게시물과 사진을 삭제할까요? 이 작업은 되돌릴 수 없어요.')) return;
    const { error } = action === 'hide'
      ? await client.from('items').update({ is_hidden: true }).eq('id', item.id)
      : await client.from('items').delete().eq('id', item.id);
    if (error) return showToast(action === 'hide' ? `비공개 처리 실패: ${error.message}` : `삭제 실패: ${error.message}`);

    if (action === 'delete') {
      const path = storagePath(item.image_url);
      if (path) {
        const { error: storageError } = await client.storage.from('campus-item-images').remove([path]);
        if (storageError) showToast(`게시물은 삭제했지만 사진 정리에 실패했어요: ${storageError.message}`);
      }
    }
    const { error: reportError } = await client.from('reports').update({ status: 'resolved' }).eq('id', reportId);
    if (reportError) return showToast(`게시물 조치는 완료했지만 신고 상태 갱신 실패: ${reportError.message}`);
    showToast(action === 'hide' ? '게시물을 비공개 처리했어요.' : '게시물과 사진을 삭제했어요.');
    await loadReports();
  }

  filter.addEventListener('change', () => {
    void loadReports();
  });
  document.querySelector('#refresh-reports').addEventListener('click', () => void loadReports());
  list.addEventListener('click', (event) => {
    const card = event.target.closest('[data-report-id]');
    if (!card || !isAdmin) return;
    const statusButton = event.target.closest('[data-report-status]');
    if (statusButton) return void setReportStatus(card.dataset.reportId, statusButton.dataset.reportStatus);
    if (event.target.closest('[data-report-hide]')) return void actOnReport(card.dataset.reportId, 'hide');
    if (event.target.closest('[data-report-delete]')) return void actOnReport(card.dataset.reportId, 'delete');
  });

  if (client) client.auth.onAuthStateChange(() => { void checkAdmin(); });
  void checkAdmin();
})();
