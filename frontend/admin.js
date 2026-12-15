(() => {
  'use strict';

  const config = window.CAMPUS_SUPABASE;
  const client = window.supabase?.createClient && config?.url && config?.key
    ? window.supabase.createClient(config.url, config.key)
    : null;
  const list = document.querySelector('#admin-report-list');
  const state = document.querySelector('#admin-page-state');
  const navigation = document.querySelector('#admin-navigation');
  const count = document.querySelector('#report-count');
  const filter = document.querySelector('#report-status-filter');
  const toast = document.querySelector('#admin-toast');
  let postRows = [];
  let memberRows = [];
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

  function rpcErrorText(section, error) {
    return error?.code === 'PGRST202'
      ? '관리자 기능 SQL이 아직 적용되지 않았어요. supabase/admin_console.sql을 실행해 주세요.'
      : `${section}을 불러오지 못했어요: ${error?.message || '알 수 없는 오류'}`;
  }

  function setAccessState(message) {
    state.textContent = message;
    state.hidden = false;
    navigation.hidden = true;
    document.querySelectorAll('[data-admin-section]').forEach((section) => { section.hidden = true; });
    count.textContent = '';
  }

  function showAdminSection(name) {
    document.querySelectorAll('[data-admin-section]').forEach((section) => {
      section.hidden = section.dataset.adminSection !== name;
    });
    document.querySelectorAll('[data-admin-tab]').forEach((button) => {
      const active = button.dataset.adminTab === name;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', String(active));
    });
    const loaders = {
      dashboard: loadDashboard,
      posts: loadPosts,
      reports: loadReports,
      verification: loadVerificationAttempts,
      members: loadMembers,
      statistics: loadStatistics
    };
    void loaders[name]?.();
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
    navigation.hidden = false;
    showAdminSection('dashboard');
  }

  async function loadReports() {
    if (!session || !isAdmin) return;
    const sectionState = document.querySelector('#reports-state');
    sectionState.hidden = true;
    list.hidden = false;
    list.innerHTML = '<p class="my-post-empty">신고를 불러오는 중이에요.</p>';
    const { data, error } = await client.from('reports')
      .select('id,item_id,reason,description,status,created_at')
      .order('created_at', { ascending: false }).limit(300);
    if (error) {
      list.hidden = true;
      sectionState.textContent = `신고를 불러오지 못했어요: ${error.message}`;
      sectionState.hidden = false;
      return;
    }

    reports = data || [];
    const itemIds = [...new Set(reports.map((report) => report.item_id))];
    const { data: itemRows, error: itemsError } = itemIds.length
      ? await client.from('items').select('id,title,item_type,location,image_url').in('id', itemIds)
      : { data: [], error: null };
    if (itemsError) {
      list.hidden = true;
      sectionState.textContent = `대상 게시물을 불러오지 못했어요: ${itemsError.message}`;
      sectionState.hidden = false;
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

  async function loadDashboard() {
    const stateNode = document.querySelector('#dashboard-state');
    const cards = document.querySelector('#dashboard-cards');
    stateNode.textContent = '현황을 불러오는 중이에요.';
    stateNode.hidden = false;
    cards.hidden = true;
    const { data, error } = await client.rpc('admin_dashboard_summary');
    if (error) {
      stateNode.textContent = rpcErrorText('현황', error);
      return;
    }
    const summary = Array.isArray(data) ? data[0] : data;
    const metrics = [
      ['전체 게시글', summary.total_posts], ['분실', summary.total_lost], ['습득', summary.total_found],
      ['진행 중', summary.open_posts], ['비공개', summary.hidden_posts], ['미확인 신고', summary.pending_reports],
      ['회원', summary.total_members], ['정지 회원', summary.suspended_members], ['오답 기록 계정', summary.active_failed_verification_accounts]
    ];
    cards.innerHTML = metrics.map(([label, value]) => `<article class="admin-stat-card"><span>${escapeHTML(label)}</span><strong>${Number(value || 0).toLocaleString('ko-KR')}</strong></article>`).join('');
    cards.hidden = false;
    stateNode.hidden = true;
  }

  function renderPosts() {
    const stateNode = document.querySelector('#posts-state');
    const listNode = document.querySelector('#admin-post-list');
    const query = document.querySelector('#post-search').value.trim().toLocaleLowerCase('ko');
    const selected = document.querySelector('#post-status-filter').value;
    const visible = postRows.filter((post) => {
      const text = `${post.title} ${post.location}`.toLocaleLowerCase('ko');
      const statusMatch = selected === 'all' || (selected === 'hidden' ? post.is_hidden : post.status === selected);
      return (!query || text.includes(query)) && statusMatch;
    });
    stateNode.hidden = visible.length > 0;
    if (!visible.length) {
      stateNode.textContent = '표시할 게시글이 없습니다.';
      listNode.innerHTML = '';
      listNode.hidden = true;
      return;
    }
    listNode.hidden = false;
    listNode.innerHTML = visible.map((post) => {
      const type = post.item_type === 'lost' ? '분실' : '습득';
      const status = post.status === 'returned' ? '반환 완료' : '진행 중';
      return `<article class="my-post-card admin-report-card" data-admin-post="${escapeHTML(post.post_id)}">
        <div class="card-top"><div class="card-badges"><span class="kind-badge">${type}</span><span class="kind-badge">${escapeHTML(status)}</span>${post.is_hidden ? '<span class="kind-badge">비공개</span>' : ''}</div><time class="card-date">${escapeHTML(dateLabel(post.created_at))}</time></div>
        <h3 class="card-title">${escapeHTML(post.title)}</h3>
        <p class="admin-report-target">${escapeHTML(post.location || '장소 미입력')}</p>
        <div class="my-post-controls">
          <button type="button" data-post-status="${post.status === 'open' ? 'returned' : 'open'}">${post.status === 'open' ? '반환 완료로 변경' : '진행 중으로 변경'}</button>
          <button type="button" data-post-visibility="${post.is_hidden ? 'show' : 'hide'}">${post.is_hidden ? '다시 공개' : '비공개'}</button>
          <button type="button" data-post-delete>삭제</button>
        </div>
      </article>`;
    }).join('');
  }

  async function loadPosts() {
    const stateNode = document.querySelector('#posts-state');
    const listNode = document.querySelector('#admin-post-list');
    stateNode.textContent = '게시글을 불러오는 중이에요.';
    stateNode.hidden = false;
    listNode.hidden = true;
    const { data, error } = await client.rpc('admin_list_posts', { p_limit: 300 });
    if (error) {
      stateNode.textContent = rpcErrorText('게시글', error);
      return;
    }
    postRows = data || [];
    renderPosts();
  }

  async function managePost(postId, action, value) {
    if (!isAdmin) return;
    const post = postRows.find((row) => row.post_id === postId);
    if (!post) return;
    if (action === 'delete' && !window.confirm('게시글과 사진을 삭제할까요? 이 작업은 되돌릴 수 없어요.')) return;
    if (action === 'delete') {
      const { error } = await client.from('items').delete().eq('id', postId);
      if (error) return showToast(`게시글을 삭제하지 못했어요: ${error.message}`);
      const path = storagePath(post.image_url);
      if (path) {
        const { error: storageError } = await client.storage.from('campus-item-images').remove([path]);
        if (storageError) showToast(`게시글은 삭제했지만 사진 정리에 실패했어요: ${storageError.message}`);
      }
    } else if (action === 'status') {
      const { error } = await client.from('items').update({ status: value }).eq('id', postId);
      if (error) return showToast(`상태를 변경하지 못했어요: ${error.message}`);
    } else if (action === 'visibility') {
      const { error } = await client.from('items').update({ is_hidden: value === 'hide' }).eq('id', postId);
      if (error) return showToast(`공개 상태를 변경하지 못했어요: ${error.message}`);
    }
    showToast(action === 'delete' ? '게시글을 삭제했어요.' : '게시글을 변경했어요.');
    await loadPosts();
    await loadDashboard();
  }

  async function loadVerificationAttempts() {
    const stateNode = document.querySelector('#verification-state');
    const listNode = document.querySelector('#verification-list');
    stateNode.textContent = '확인 시도를 불러오는 중이에요.';
    stateNode.hidden = false;
    listNode.hidden = true;
    const { data, error } = await client.rpc('admin_list_verification_attempts', { p_limit: 200 });
    if (error) {
      stateNode.textContent = rpcErrorText('확인 시도', error);
      return;
    }
    const attempts = data || [];
    if (!attempts.length) {
      stateNode.textContent = '최근 오답 시도가 없습니다.';
      return;
    }
    stateNode.hidden = true;
    listNode.hidden = false;
    listNode.innerHTML = attempts.map((entry) => `<article class="my-post-card admin-report-card">
      <div class="card-top"><div class="card-badges"><span class="kind-badge">오답 ${Number(entry.attempt_count)}회</span>${entry.claimant_suspended ? '<span class="kind-badge">계정 정지</span>' : ''}</div><time class="card-date">${escapeHTML(dateLabel(entry.window_started_at))}</time></div>
      <h3 class="card-title">${escapeHTML(entry.item_title || '삭제된 게시글')}</h3>
      <p class="admin-member-meta">대상: ${entry.item_type === 'lost' ? '분실' : entry.item_type === 'found' ? '습득' : '알 수 없음'} · 확인 시도 계정: ${escapeHTML(entry.claimant_email || '계정 정보 없음')}</p>
    </article>`).join('');
  }

  function renderMembers() {
    const stateNode = document.querySelector('#members-state');
    const listNode = document.querySelector('#admin-member-list');
    const query = document.querySelector('#member-search').value.trim().toLocaleLowerCase('ko');
    const visible = memberRows.filter((member) => `${member.display_name} ${member.email}`.toLocaleLowerCase('ko').includes(query));
    if (!visible.length) {
      stateNode.textContent = '검색 결과가 없습니다.';
      stateNode.hidden = false;
      listNode.hidden = true;
      return;
    }
    stateNode.hidden = true;
    listNode.hidden = false;
    listNode.innerHTML = visible.map((member) => {
      const protectedAccount = member.is_admin || member.user_id === session.user.id;
      const action = member.is_suspended ? 'unsuspend' : 'suspend';
      const button = protectedAccount ? '' : `<button type="button" data-member-action="${action}">${member.is_suspended ? '정지 해제' : '계정 정지'}</button>`;
      return `<article class="my-post-card admin-report-card" data-member-id="${escapeHTML(member.user_id)}">
        <div class="card-top"><div class="card-badges"><span class="kind-badge">${member.is_admin ? '관리자' : '회원'}</span><span class="kind-badge">${member.is_suspended ? '정지' : '정상'}</span></div><time class="card-date">가입 ${escapeHTML(dateLabel(member.joined_at))}</time></div>
        <h3 class="card-title">${escapeHTML(member.display_name)}</h3>
        <p class="admin-member-meta">${escapeHTML(member.email)} · 게시글 ${Number(member.post_count || 0)}개${member.suspension_reason ? `<br>정지 사유: ${escapeHTML(member.suspension_reason)}` : ''}</p>
        <div class="my-post-controls">${button}</div>
      </article>`;
    }).join('');
  }

  async function loadMembers() {
    const stateNode = document.querySelector('#members-state');
    const listNode = document.querySelector('#admin-member-list');
    stateNode.textContent = '회원을 불러오는 중이에요.';
    stateNode.hidden = false;
    listNode.hidden = true;
    const { data, error } = await client.rpc('admin_list_members', { p_limit: 300 });
    if (error) {
      stateNode.textContent = rpcErrorText('회원 목록', error);
      return;
    }
    memberRows = data || [];
    renderMembers();
  }

  async function changeMemberSuspension(userId, suspend) {
    if (!isAdmin) return;
    const reason = document.querySelector('#member-suspension-reason').value.trim();
    if (suspend && !reason) return showToast('계정을 정지하려면 사유를 입력해 주세요.');
    if (!window.confirm(suspend ? '이 회원 계정을 정지할까요?' : '이 회원의 계정 정지를 해제할까요?')) return;
    const { error } = await client.rpc('admin_set_member_suspension', {
      p_user_id: userId,
      p_is_suspended: suspend,
      p_reason: suspend ? reason : null
    });
    if (error) return showToast(`회원 상태를 바꾸지 못했어요: ${error.message}`);
    showToast(suspend ? '계정을 정지했어요.' : '계정 정지를 해제했어요.');
    await loadMembers();
    await loadDashboard();
  }

  async function loadStatistics() {
    const stateNode = document.querySelector('#statistics-state');
    const listNode = document.querySelector('#statistics-list');
    stateNode.textContent = '통계를 불러오는 중이에요.';
    stateNode.hidden = false;
    listNode.hidden = true;
    const { data, error } = await client.rpc('admin_statistics', { p_months: 12 });
    if (error) {
      stateNode.textContent = rpcErrorText('통계', error);
      return;
    }
    const rows = data || [];
    if (!rows.length) {
      stateNode.textContent = '표시할 통계가 없습니다.';
      return;
    }
    const max = Math.max(1, ...rows.flatMap((row) => [Number(row.lost_posts), Number(row.found_posts)]));
    stateNode.hidden = true;
    listNode.hidden = false;
    listNode.innerHTML = rows.map((row) => {
      const month = String(row.month_start || '').slice(0, 7);
      const lostWidth = Math.max(Number(row.lost_posts) ? 2 : 0, Math.round(Number(row.lost_posts) / max * 100));
      const foundWidth = Math.max(Number(row.found_posts) ? 2 : 0, Math.round(Number(row.found_posts) / max * 100));
      return `<div class="admin-stat-row"><strong>${escapeHTML(month)}</strong><div class="admin-stat-bars" aria-label="분실·습득 게시물"><span style="width:${lostWidth}%"></span><span style="width:${foundWidth}%"></span></div><div class="admin-stat-values">분실 ${Number(row.lost_posts)} · 습득 ${Number(row.found_posts)}<br>신고 ${Number(row.reports)}</div></div>`;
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

  navigation.addEventListener('click', (event) => {
    const tab = event.target.closest('[data-admin-tab]');
    if (tab && isAdmin) showAdminSection(tab.dataset.adminTab);
  });
  filter.addEventListener('change', () => void loadReports());
  document.querySelector('#post-search').addEventListener('input', renderPosts);
  document.querySelector('#post-status-filter').addEventListener('change', renderPosts);
  document.querySelector('#member-search').addEventListener('input', renderMembers);
  document.querySelector('#refresh-reports').addEventListener('click', () => void loadReports());
  document.querySelector('#refresh-dashboard').addEventListener('click', () => void loadDashboard());
  document.querySelector('#refresh-posts').addEventListener('click', () => void loadPosts());
  document.querySelector('#refresh-verification').addEventListener('click', () => void loadVerificationAttempts());
  document.querySelector('#refresh-members').addEventListener('click', () => void loadMembers());
  document.querySelector('#refresh-statistics').addEventListener('click', () => void loadStatistics());
  list.addEventListener('click', (event) => {
    const card = event.target.closest('[data-report-id]');
    if (!card || !isAdmin) return;
    const statusButton = event.target.closest('[data-report-status]');
    if (statusButton) return void setReportStatus(card.dataset.reportId, statusButton.dataset.reportStatus);
    if (event.target.closest('[data-report-hide]')) return void actOnReport(card.dataset.reportId, 'hide');
    if (event.target.closest('[data-report-delete]')) return void actOnReport(card.dataset.reportId, 'delete');
  });
  document.querySelector('#admin-post-list').addEventListener('click', (event) => {
    const card = event.target.closest('[data-admin-post]');
    if (!card || !isAdmin) return;
    const status = event.target.closest('[data-post-status]');
    if (status) return void managePost(card.dataset.adminPost, 'status', status.dataset.postStatus);
    const visibility = event.target.closest('[data-post-visibility]');
    if (visibility) return void managePost(card.dataset.adminPost, 'visibility', visibility.dataset.postVisibility);
    if (event.target.closest('[data-post-delete]')) return void managePost(card.dataset.adminPost, 'delete');
  });
  document.querySelector('#admin-member-list').addEventListener('click', (event) => {
    const card = event.target.closest('[data-member-id]');
    const action = event.target.closest('[data-member-action]');
    if (!card || !action || !isAdmin) return;
    void changeMemberSuspension(card.dataset.memberId, action.dataset.memberAction === 'suspend');
  });

  if (client) client.auth.onAuthStateChange(() => { void checkAdmin(); });
  void checkAdmin();
})();
