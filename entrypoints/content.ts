import type { CaptureBody, CaptureHeader, CaptureMessage, CapturedRequest, CaptureState } from '../lib/types';

type RuntimeResponse<T extends Record<string, unknown>> = {
  ok: boolean;
  error?: string;
} & T;

type DetailTab = 'request-headers' | 'request-body' | 'response-headers' | 'response-body';

type ExportOptions = {
  includeRequestHeaders: boolean;
  includeRequestBody: boolean;
  includeResponseHeaders: boolean;
  includeResponseBody: boolean;
};

const HOST_ID = 'api-capture-inspector-host';
const SPLIT_MIN_LIST_WIDTH = 260;
const SPLIT_MIN_DETAIL_WIDTH = 320;

export default defineContentScript({
  matches: ['<all_urls>'],
  runAt: 'document_idle',
  main() {
    const existingHost = document.getElementById(HOST_ID);
    if (existingHost) {
      existingHost.remove();
    }

    const host = document.createElement('div');
    host.id = HOST_ID;
    document.documentElement.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });

    const state: CaptureState = {
      tabId: -1,
      enabled: false,
      attached: false,
      requestCount: 0
    };
    const requestMap = new Map<string, CapturedRequest>();
    const selectedRequestIds = new Set<string>();
    const exportOptions: ExportOptions = {
      includeRequestHeaders: true,
      includeRequestBody: true,
      includeResponseHeaders: false,
      includeResponseBody: true
    };

    let selectedRequestId: string | null = null;
    let selectedDetailTab: DetailTab = 'request-headers';
    let keyword = '';
    let panelVisible = false;
    let exportOptionsVisible = false;
    let statusTimer: number | null = null;
    let resizing = false;

    const style = document.createElement('style');
    style.textContent = getStyles();
    shadow.appendChild(style);

    const wrapper = document.createElement('div');
    wrapper.className = 'wxt-api-capture';
    shadow.appendChild(wrapper);

    const actionButton = document.createElement('button');
    actionButton.className = 'wxt-api-capture__fab';
    actionButton.type = 'button';
    actionButton.textContent = 'API';
    wrapper.appendChild(actionButton);

    const badge = document.createElement('span');
    badge.className = 'wxt-api-capture__badge';
    badge.textContent = '0';
    actionButton.appendChild(badge);

    const panel = document.createElement('section');
    panel.className = 'wxt-api-capture__panel';
    panel.hidden = true;
    wrapper.appendChild(panel);

    const header = document.createElement('header');
    header.className = 'wxt-api-capture__header';
    panel.appendChild(header);

    const title = document.createElement('strong');
    title.textContent = 'API Capture Inspector';
    header.appendChild(title);

    const controls = document.createElement('div');
    controls.className = 'wxt-api-capture__controls';
    header.appendChild(controls);

    const toggleCaptureButton = document.createElement('button');
    toggleCaptureButton.type = 'button';
    controls.appendChild(toggleCaptureButton);

    const clearButton = document.createElement('button');
    clearButton.type = 'button';
    clearButton.textContent = '清空';
    controls.appendChild(clearButton);

    const closeButton = document.createElement('button');
    closeButton.type = 'button';
    closeButton.textContent = '关闭';
    controls.appendChild(closeButton);

    const toolbar = document.createElement('div');
    toolbar.className = 'wxt-api-capture__toolbar';
    panel.appendChild(toolbar);

    const toolbarMain = document.createElement('div');
    toolbarMain.className = 'wxt-api-capture__toolbar-main';
    toolbar.appendChild(toolbarMain);

    const searchInput = document.createElement('input');
    searchInput.type = 'search';
    searchInput.placeholder = '搜索 URL / 方法 / 状态码';
    toolbarMain.appendChild(searchInput);

    const toolbarActions = document.createElement('div');
    toolbarActions.className = 'wxt-api-capture__toolbar-actions';
    toolbarMain.appendChild(toolbarActions);

    const selectAllButton = document.createElement('button');
    selectAllButton.type = 'button';
    selectAllButton.textContent = '全选';
    toolbarActions.appendChild(selectAllButton);

    const exportButton = document.createElement('button');
    exportButton.type = 'button';
    exportButton.textContent = '导出 JSON';
    toolbarActions.appendChild(exportButton);

    const selectedInfo = document.createElement('span');
    selectedInfo.className = 'wxt-api-capture__selected-info';
    toolbarActions.appendChild(selectedInfo);

    const statusLine = document.createElement('div');
    statusLine.className = 'wxt-api-capture__status-line';
    statusLine.hidden = true;
    toolbar.appendChild(statusLine);

    const exportPopover = document.createElement('div');
    exportPopover.className = 'wxt-api-capture__export-popover';
    toolbar.appendChild(exportPopover);

    const exportTitle = document.createElement('strong');
    exportTitle.textContent = '导出字段';
    exportPopover.appendChild(exportTitle);

    const exportList = document.createElement('div');
    exportList.className = 'wxt-api-capture__export-list';
    exportPopover.appendChild(exportList);

    const optionMap: Record<keyof ExportOptions, HTMLInputElement> = {
      includeRequestHeaders: createExportOption(exportList, '请求头', exportOptions.includeRequestHeaders, (checked) => {
        exportOptions.includeRequestHeaders = checked;
      }),
      includeRequestBody: createExportOption(exportList, '请求体', exportOptions.includeRequestBody, (checked) => {
        exportOptions.includeRequestBody = checked;
      }),
      includeResponseHeaders: createExportOption(exportList, '返回头', exportOptions.includeResponseHeaders, (checked) => {
        exportOptions.includeResponseHeaders = checked;
      }),
      includeResponseBody: createExportOption(exportList, '返回体', exportOptions.includeResponseBody, (checked) => {
        exportOptions.includeResponseBody = checked;
      })
    };

    const exportActions = document.createElement('div');
    exportActions.className = 'wxt-api-capture__export-actions';
    exportPopover.appendChild(exportActions);

    const confirmExportButton = document.createElement('button');
    confirmExportButton.type = 'button';
    confirmExportButton.textContent = '确认导出';
    exportActions.appendChild(confirmExportButton);

    const cancelExportButton = document.createElement('button');
    cancelExportButton.type = 'button';
    cancelExportButton.textContent = '取消';
    exportActions.appendChild(cancelExportButton);

    const layout = document.createElement('div');
    layout.className = 'wxt-api-capture__layout';
    panel.appendChild(layout);

    const listSection = document.createElement('div');
    listSection.className = 'wxt-api-capture__list';
    listSection.style.width = '44%';
    layout.appendChild(listSection);

    const splitter = document.createElement('div');
    splitter.className = 'wxt-api-capture__splitter';
    splitter.title = '拖拽调整左右宽度';
    layout.appendChild(splitter);

    const detailSection = document.createElement('div');
    detailSection.className = 'wxt-api-capture__detail';
    layout.appendChild(detailSection);

    const detailTabs = document.createElement('div');
    detailTabs.className = 'wxt-api-capture__detail-tabs';
    detailSection.appendChild(detailTabs);

    const detailContent = document.createElement('pre');
    detailContent.className = 'wxt-api-capture__detail-content';
    detailSection.appendChild(detailContent);

    const tabButtons: Array<{ key: DetailTab; button: HTMLButtonElement }> = [
      ['request-headers', '请求头'],
      ['request-body', '请求体'],
      ['response-headers', '返回头'],
      ['response-body', '返回体']
    ].map(([key, label]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label as string;
      button.addEventListener('click', () => {
        selectedDetailTab = key as DetailTab;
        renderDetail();
        renderTabButtons();
      });
      detailTabs.appendChild(button);
      return { key: key as DetailTab, button };
    });

    actionButton.addEventListener('click', () => {
      panelVisible = !panelVisible;
      panel.hidden = !panelVisible;
      if (!panelVisible) {
        closeExportPopover();
      } else {
        requestAnimationFrame(() => normalizeSplitWidth());
      }
    });

    toggleCaptureButton.addEventListener('click', async () => {
      const response = await sendRuntimeMessage<{ state: CaptureState }>({ type: 'CAPTURE_TOGGLE' });
      applyState(state, response.state);
      renderHeaderState();
    });

    clearButton.addEventListener('click', async () => {
      const response = await sendRuntimeMessage<{ state: CaptureState }>({ type: 'CAPTURE_CLEAR' });
      applyState(state, response.state);
      requestMap.clear();
      selectedRequestIds.clear();
      selectedRequestId = null;
      closeExportPopover();
      clearStatus(statusLine);
      renderAll();
    });

    closeButton.addEventListener('click', () => {
      panelVisible = false;
      panel.hidden = true;
      closeExportPopover();
      endResize();
    });

    window.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !panelVisible) {
        return;
      }
      panelVisible = false;
      panel.hidden = true;
      closeExportPopover();
      endResize();
    });

    splitter.addEventListener('pointerdown', (event) => {
      if (!panelVisible) {
        return;
      }
      resizing = true;
      splitter.setPointerCapture(event.pointerId);
      layout.classList.add('is-resizing');
      document.body.style.userSelect = 'none';
      resizeByClientX(event.clientX);
    });

    splitter.addEventListener('pointermove', (event) => {
      if (!resizing) {
        return;
      }
      resizeByClientX(event.clientX);
    });

    splitter.addEventListener('pointerup', () => {
      endResize();
    });

    splitter.addEventListener('pointercancel', () => {
      endResize();
    });

    window.addEventListener('resize', () => {
      normalizeSplitWidth();
    });

    searchInput.addEventListener('input', () => {
      keyword = searchInput.value.trim().toLowerCase();
      renderList();
      renderSelectionState();
    });

    selectAllButton.addEventListener('click', () => {
      toggleSelectAllFiltered();
      renderSelectionState();
      renderList();
    });

    exportButton.addEventListener('click', () => {
      exportOptionsVisible = !exportOptionsVisible;
      renderExportPopover();
    });

    cancelExportButton.addEventListener('click', () => {
      closeExportPopover();
    });

    confirmExportButton.addEventListener('click', () => {
      const selectedRequests = getSortedRequests().filter((request) => selectedRequestIds.has(request.id));
      if (selectedRequests.length === 0) {
        showStatus(statusLine, '请先勾选要导出的请求', statusTimer, (value) => {
          statusTimer = value;
        });
        return;
      }

      const exported = selectedRequests.map((request) => toExportRecord(request, exportOptions));
      const payload = {
        exportedAt: new Date().toISOString(),
        tabId: state.tabId,
        count: exported.length,
        options: exportOptions,
        requests: exported
      };

      downloadJson(
        JSON.stringify(payload, null, 2),
        `api-capture-${formatExportDate(new Date())}.json`
      );
      closeExportPopover();
      showStatus(statusLine, `已导出 ${exported.length} 条请求`, statusTimer, (value) => {
        statusTimer = value;
      });
    });

    panel.addEventListener('click', (event) => {
      if (!exportOptionsVisible) {
        return;
      }
      const target = event.target;
      if (!(target instanceof Node)) {
        return;
      }
      if (exportPopover.contains(target) || exportButton.contains(target)) {
        return;
      }
      closeExportPopover();
    });

    chrome.runtime.onMessage.addListener((message: any) => {
      if (message?.type === 'CAPTURE_STATE' && message.state) {
        applyState(state, message.state as CaptureState);
        renderHeaderState();
        return;
      }

      if (message?.type === 'CAPTURE_UPDATED' && message.request) {
        const request = message.request as CapturedRequest;
        requestMap.set(request.id, request);
        if (!selectedRequestId) {
          selectedRequestId = request.id;
        }
        if (message.state) {
          applyState(state, message.state as CaptureState);
        }
        renderAll();
        return;
      }

      if (message?.type === 'CAPTURE_CLEARED') {
        requestMap.clear();
        selectedRequestIds.clear();
        selectedRequestId = null;
        if (message.state) {
          applyState(state, message.state as CaptureState);
        }
        renderAll();
      }
    });

    void initialize();

    async function initialize(): Promise<void> {
      try {
        const stateResp = await sendRuntimeMessage<{ state: CaptureState }>({ type: 'CAPTURE_GET_STATE' });
        applyState(state, stateResp.state);
      } catch {}

      try {
        const requestsResp = await sendRuntimeMessage<{ requests: CapturedRequest[]; state: CaptureState }>({
          type: 'CAPTURE_GET_REQUESTS'
        });
        applyState(state, requestsResp.state);
        requestMap.clear();
        for (const req of requestsResp.requests) {
          requestMap.set(req.id, req);
        }
        const latest = getSortedRequests()[0];
        selectedRequestId = latest?.id ?? null;
      } catch {}

      renderAll();
    }

    function renderAll(): void {
      cleanupSelections();
      renderHeaderState();
      renderTabButtons();
      renderSelectionState();
      renderExportPopover();
      renderList();
      renderDetail();
    }

    function renderHeaderState(): void {
      badge.textContent = String(state.requestCount);
      actionButton.classList.toggle('is-enabled', state.enabled);
      toggleCaptureButton.textContent = state.enabled ? '停止捕获' : '开始捕获';
    }

    function renderSelectionState(): void {
      const filtered = getFilteredRequests();
      const selectedInFilter = filtered.filter((item) => selectedRequestIds.has(item.id)).length;
      const allSelected = filtered.length > 0 && selectedInFilter === filtered.length;
      selectAllButton.textContent = allSelected ? '取消全选' : '全选';
      selectAllButton.disabled = filtered.length === 0;
      selectedInfo.textContent = `已选 ${selectedRequestIds.size}`;
    }

    function renderExportPopover(): void {
      exportPopover.classList.toggle('is-open', exportOptionsVisible);
      optionMap.includeRequestHeaders.checked = exportOptions.includeRequestHeaders;
      optionMap.includeRequestBody.checked = exportOptions.includeRequestBody;
      optionMap.includeResponseHeaders.checked = exportOptions.includeResponseHeaders;
      optionMap.includeResponseBody.checked = exportOptions.includeResponseBody;
    }

    function closeExportPopover(): void {
      exportOptionsVisible = false;
      renderExportPopover();
    }

    function renderTabButtons(): void {
      for (const tab of tabButtons) {
        tab.button.classList.toggle('is-active', tab.key === selectedDetailTab);
      }
    }

    function renderList(): void {
      const requests = getFilteredRequests();
      listSection.innerHTML = '';

      if (requests.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'wxt-api-capture__empty';
        empty.textContent = keyword ? '没有匹配请求' : '暂无捕获请求';
        listSection.appendChild(empty);
        return;
      }

      for (const request of requests) {
        const row = document.createElement('div');
        row.className = 'wxt-api-capture__item-row';

        const selectCell = document.createElement('div');
        selectCell.className = 'wxt-api-capture__select-cell';
        row.appendChild(selectCell);

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.className = 'wxt-api-capture__checkbox';
        checkbox.checked = selectedRequestIds.has(request.id);
        checkbox.addEventListener('change', () => {
          if (checkbox.checked) {
            selectedRequestIds.add(request.id);
          } else {
            selectedRequestIds.delete(request.id);
          }
          renderSelectionState();
        });
        selectCell.appendChild(checkbox);

        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'wxt-api-capture__item';
        if (request.id === selectedRequestId) {
          item.classList.add('is-active');
        }
        row.appendChild(item);

        const method = document.createElement('span');
        method.className = 'wxt-api-capture__method';
        method.textContent = request.method;
        item.appendChild(method);

        const path = document.createElement('span');
        path.className = 'wxt-api-capture__path';
        path.textContent = shortenUrl(request.url);
        item.appendChild(path);

        const status = document.createElement('span');
        status.className = 'wxt-api-capture__status';
        status.textContent = request.status ? String(request.status) : '-';
        item.appendChild(status);

        item.addEventListener('click', () => {
          selectedRequestId = request.id;
          renderList();
          renderDetail();
        });

        listSection.appendChild(row);
      }
    }

    function renderDetail(): void {
      const request = selectedRequestId ? requestMap.get(selectedRequestId) ?? null : null;
      if (!request) {
        detailContent.textContent = '请选择一条请求';
        return;
      }

      if (selectedDetailTab === 'request-headers') {
        detailContent.textContent = headerText(request.requestHeaders);
        return;
      }

      if (selectedDetailTab === 'response-headers') {
        detailContent.textContent = headerText(request.responseHeaders);
        return;
      }

      if (selectedDetailTab === 'request-body') {
        detailContent.textContent = bodyText(request.requestBody);
        return;
      }

      detailContent.textContent = bodyText(request.responseBody);
    }

    function toggleSelectAllFiltered(): void {
      const filtered = getFilteredRequests();
      const allSelected = filtered.length > 0 && filtered.every((item) => selectedRequestIds.has(item.id));
      if (allSelected) {
        for (const item of filtered) {
          selectedRequestIds.delete(item.id);
        }
      } else {
        for (const item of filtered) {
          selectedRequestIds.add(item.id);
        }
      }
    }

    function cleanupSelections(): void {
      for (const id of Array.from(selectedRequestIds.values())) {
        if (!requestMap.has(id)) {
          selectedRequestIds.delete(id);
        }
      }

      if (selectedRequestId && !requestMap.has(selectedRequestId)) {
        selectedRequestId = getSortedRequests()[0]?.id ?? null;
      }
    }

    function getSortedRequests(): CapturedRequest[] {
      return Array.from(requestMap.values()).sort((a, b) => b.startTime - a.startTime);
    }

    function getFilteredRequests(): CapturedRequest[] {
      return getSortedRequests().filter((request) => matchKeyword(request, keyword));
    }

    function resizeByClientX(clientX: number): void {
      const bounds = layout.getBoundingClientRect();
      if (bounds.width <= 0) {
        return;
      }
      const rawWidth = clientX - bounds.left;
      const next = clampListWidth(rawWidth, bounds.width);
      listSection.style.width = `${next}px`;
    }

    function normalizeSplitWidth(): void {
      const totalWidth = layout.getBoundingClientRect().width;
      if (totalWidth <= 0) {
        return;
      }
      const current = listSection.getBoundingClientRect().width || totalWidth * 0.44;
      const next = clampListWidth(current, totalWidth);
      listSection.style.width = `${next}px`;
    }

    function clampListWidth(width: number, totalWidth: number): number {
      const max = Math.max(SPLIT_MIN_LIST_WIDTH, totalWidth - SPLIT_MIN_DETAIL_WIDTH - 8);
      return Math.min(max, Math.max(SPLIT_MIN_LIST_WIDTH, width));
    }

    function endResize(): void {
      if (!resizing) {
        return;
      }
      resizing = false;
      layout.classList.remove('is-resizing');
      document.body.style.userSelect = '';
    }
  }
});

async function sendRuntimeMessage<T extends Record<string, unknown>>(message: CaptureMessage): Promise<T> {
  const response = (await chrome.runtime.sendMessage(message)) as RuntimeResponse<T>;
  if (!response?.ok) {
    throw new Error(response?.error ?? 'Unknown runtime error');
  }
  return response;
}

function applyState(target: CaptureState, from: CaptureState): void {
  target.tabId = from.tabId;
  target.enabled = from.enabled;
  target.attached = from.attached;
  target.requestCount = from.requestCount;
}

function headerText(headers: CaptureHeader[]): string {
  if (!headers.length) {
    return '暂无头信息';
  }
  return headers.map((item) => `${item.name}: ${item.value}`).join('\n');
}

function bodyText(body?: CaptureBody): string {
  if (!body) {
    return '暂无内容';
  }
  if (body.unavailableReason) {
    return body.unavailableReason;
  }
  if (body.base64Encoded) {
    const base = body.text.length > 2000 ? `${body.text.slice(0, 2000)}...` : body.text;
    return `[Base64 Encoded]\n${base}`;
  }

  let text = body.text;
  try {
    const parsed = JSON.parse(text);
    text = JSON.stringify(parsed, null, 2);
  } catch {}

  if (body.isTruncated) {
    return `${text}\n\n[内容过大，已截断展示]`;
  }
  return text || '空内容';
}

function shortenUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}` || parsed.hostname;
  } catch {
    return url.length > 80 ? `${url.slice(0, 80)}...` : url;
  }
}

function matchKeyword(request: CapturedRequest, keyword: string): boolean {
  if (!keyword) {
    return true;
  }
  const status = request.status ? String(request.status) : '';
  const haystack = `${request.method} ${request.url} ${status}`.toLowerCase();
  return haystack.includes(keyword);
}

function toExportRecord(request: CapturedRequest, options: ExportOptions): Record<string, unknown> {
  const record: Record<string, unknown> = {
    id: request.id,
    method: request.method,
    url: request.url,
    status: request.status,
    statusText: request.statusText,
    resourceType: request.resourceType,
    startTime: request.startTime,
    endTime: request.endTime,
    durationMs: request.durationMs,
    mimeType: request.mimeType,
    encodedDataLength: request.encodedDataLength,
    errorText: request.errorText
  };

  if (options.includeRequestHeaders) {
    record.requestHeaders = request.requestHeaders;
  }
  if (options.includeRequestBody) {
    record.requestBody = request.requestBody ?? null;
  }
  if (options.includeResponseHeaders) {
    record.responseHeaders = request.responseHeaders;
  }
  if (options.includeResponseBody) {
    record.responseBody = request.responseBody ?? null;
  }

  return record;
}

function downloadJson(content: string, filename: string): void {
  const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(objectUrl);
}

function formatExportDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hour = String(date.getHours()).padStart(2, '0');
  const minute = String(date.getMinutes()).padStart(2, '0');
  const second = String(date.getSeconds()).padStart(2, '0');
  return `${year}${month}${day}-${hour}${minute}${second}`;
}

function createExportOption(
  container: HTMLElement,
  labelText: string,
  checked: boolean,
  onChange: (checked: boolean) => void
): HTMLInputElement {
  const label = document.createElement('label');
  label.className = 'wxt-api-capture__export-option';
  container.appendChild(label);

  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.checked = checked;
  checkbox.addEventListener('change', () => onChange(checkbox.checked));
  label.appendChild(checkbox);

  const text = document.createElement('span');
  text.textContent = labelText;
  label.appendChild(text);

  return checkbox;
}

function showStatus(
  statusLine: HTMLDivElement,
  message: string,
  currentTimer: number | null,
  setTimer: (timer: number | null) => void
): void {
  if (currentTimer !== null) {
    window.clearTimeout(currentTimer);
    setTimer(null);
  }

  statusLine.textContent = message;
  statusLine.hidden = false;
  const timer = window.setTimeout(() => {
    clearStatus(statusLine);
    setTimer(null);
  }, 3000);
  setTimer(timer);
}

function clearStatus(statusLine: HTMLDivElement): void {
  statusLine.hidden = true;
  statusLine.textContent = '';
}

function getStyles(): string {
  return `
    .wxt-api-capture {
      position: fixed;
      right: 16px;
      bottom: 16px;
      z-index: 2147483647;
      font-family: Inter, "PingFang SC", "Microsoft YaHei", sans-serif;
    }

    .wxt-api-capture__fab {
      position: relative;
      width: 52px;
      height: 52px;
      border-radius: 50%;
      border: none;
      color: #fff;
      font-weight: 700;
      background: #6b7280;
      box-shadow: 0 8px 20px rgba(15, 23, 42, 0.2);
      cursor: pointer;
    }

    .wxt-api-capture__fab.is-enabled {
      background: #10b981;
    }

    .wxt-api-capture__badge {
      position: absolute;
      top: -7px;
      right: -7px;
      min-width: 20px;
      height: 20px;
      border-radius: 10px;
      background: #ef4444;
      color: #fff;
      font-size: 11px;
      line-height: 20px;
      padding: 0 4px;
      text-align: center;
      box-sizing: border-box;
    }

    .wxt-api-capture__panel {
      width: min(960px, calc(100vw - 32px));
      height: min(70vh, 680px);
      margin-bottom: 12px;
      border: 1px solid #e5e7eb;
      border-radius: 10px;
      overflow: hidden;
      background: #fff;
      color: #0f172a;
      box-shadow: 0 20px 50px rgba(15, 23, 42, 0.25);
      display: grid;
      grid-template-rows: auto auto 1fr;
    }

    .wxt-api-capture__panel[hidden] {
      display: none !important;
    }

    .wxt-api-capture__header {
      min-height: 46px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 0 12px;
      border-bottom: 1px solid #e5e7eb;
      background: #f8fafc;
      font-size: 13px;
      box-sizing: border-box;
    }

    .wxt-api-capture__controls {
      display: flex;
      gap: 8px;
    }

    .wxt-api-capture__controls > button {
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      background: #fff;
      color: #0f172a;
      cursor: pointer;
      padding: 4px 10px;
      font-size: 12px;
    }

    .wxt-api-capture__toolbar {
      position: relative;
      border-bottom: 1px solid #e5e7eb;
      padding: 8px 12px;
      box-sizing: border-box;
      background: #fff;
    }

    .wxt-api-capture__toolbar-main {
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .wxt-api-capture__toolbar-main > input {
      flex: 1;
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      padding: 6px 10px;
      font-size: 12px;
      box-sizing: border-box;
      outline: none;
      min-width: 120px;
    }

    .wxt-api-capture__toolbar-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      justify-content: flex-end;
    }

    .wxt-api-capture__toolbar-actions > button {
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      background: #fff;
      color: #0f172a;
      cursor: pointer;
      padding: 5px 10px;
      font-size: 12px;
      white-space: nowrap;
    }

    .wxt-api-capture__toolbar-actions > button:disabled {
      opacity: 0.6;
      cursor: not-allowed;
    }

    .wxt-api-capture__selected-info {
      font-size: 12px;
      color: #64748b;
      white-space: nowrap;
    }

    .wxt-api-capture__status-line {
      margin-top: 6px;
      color: #0369a1;
      font-size: 12px;
    }

    .wxt-api-capture__export-popover {
      position: absolute;
      right: 12px;
      top: 46px;
      z-index: 2;
      width: 220px;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      background: #fff;
      box-shadow: 0 12px 30px rgba(15, 23, 42, 0.15);
      padding: 10px;
      box-sizing: border-box;
      display: none;
      gap: 8px;
      font-size: 12px;
    }

    .wxt-api-capture__export-popover.is-open {
      display: grid;
    }

    .wxt-api-capture__export-list {
      display: grid;
      gap: 6px;
    }

    .wxt-api-capture__export-option {
      display: flex;
      align-items: center;
      gap: 8px;
      color: #334155;
    }

    .wxt-api-capture__export-actions {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
    }

    .wxt-api-capture__export-actions > button {
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      background: #fff;
      color: #0f172a;
      cursor: pointer;
      padding: 4px 8px;
      font-size: 12px;
    }

    .wxt-api-capture__layout {
      display: flex;
      min-height: 0;
    }

    .wxt-api-capture__layout.is-resizing {
      cursor: col-resize;
    }

    .wxt-api-capture__list {
      flex: 0 0 auto;
      min-width: 260px;
      overflow: auto;
      background: #fff;
    }

    .wxt-api-capture__splitter {
      width: 8px;
      cursor: col-resize;
      background: linear-gradient(to right, transparent 0, #e2e8f0 50%, transparent 100%);
      flex: 0 0 8px;
      touch-action: none;
    }

    .wxt-api-capture__item-row {
      display: grid;
      grid-template-columns: 30px 1fr;
      align-items: stretch;
      border-bottom: 1px solid #f1f5f9;
    }

    .wxt-api-capture__select-cell {
      display: flex;
      align-items: center;
      justify-content: center;
      background: #fff;
    }

    .wxt-api-capture__checkbox {
      width: 14px;
      height: 14px;
      accent-color: #0284c7;
      cursor: pointer;
    }

    .wxt-api-capture__item {
      width: 100%;
      border: none;
      background: #fff;
      display: grid;
      grid-template-columns: 58px 1fr 56px;
      align-items: center;
      padding: 8px 10px;
      gap: 8px;
      cursor: pointer;
      color: inherit;
      text-align: left;
      box-sizing: border-box;
      font-size: 12px;
    }

    .wxt-api-capture__item:hover {
      background: #f8fafc;
    }

    .wxt-api-capture__item.is-active {
      background: #ecfeff;
    }

    .wxt-api-capture__method {
      font-weight: 600;
      color: #0369a1;
    }

    .wxt-api-capture__path {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: #334155;
    }

    .wxt-api-capture__status {
      color: #64748b;
      text-align: right;
      font-variant-numeric: tabular-nums;
    }

    .wxt-api-capture__empty {
      padding: 16px;
      color: #64748b;
      font-size: 12px;
    }

    .wxt-api-capture__detail {
      flex: 1;
      min-width: 320px;
      display: grid;
      grid-template-rows: 42px 1fr;
      overflow: hidden;
      background: #fff;
      min-height: 0;
    }

    .wxt-api-capture__detail-tabs {
      display: flex;
      align-items: center;
      gap: 8px;
      border-bottom: 1px solid #e5e7eb;
      padding: 0 10px;
    }

    .wxt-api-capture__detail-tabs > button {
      border: none;
      background: transparent;
      cursor: pointer;
      color: #334155;
      font-size: 12px;
      padding: 8px 4px;
      border-bottom: 2px solid transparent;
    }

    .wxt-api-capture__detail-tabs > button.is-active {
      color: #0284c7;
      border-bottom-color: #0284c7;
    }

    .wxt-api-capture__detail-content {
      margin: 0;
      padding: 12px;
      white-space: pre-wrap;
      word-break: break-word;
      overflow: auto;
      font-size: 12px;
      line-height: 1.5;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
      background: #fafafa;
    }
  `;
}
