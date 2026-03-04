import type { CaptureBody, CaptureHeader, CaptureMessage, CapturedRequest, CaptureState } from '../lib/types';

type RuntimeResponse<T extends Record<string, unknown>> = {
  ok: boolean;
  error?: string;
} & T;

type DetailTab = 'request-headers' | 'request-body' | 'response-headers' | 'response-body';

const HOST_ID = 'api-capture-inspector-host';

export default defineContentScript({
  matches: ['<all_urls>'],
  runAt: 'document_idle',
  main() {
    if (document.getElementById(HOST_ID)) {
      return;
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
    let selectedRequestId: string | null = null;
    let selectedDetailTab: DetailTab = 'request-headers';
    let keyword = '';
    let panelVisible = false;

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

    const searchInput = document.createElement('input');
    searchInput.type = 'search';
    searchInput.placeholder = '搜索 URL / 方法 / 状态码';
    toolbar.appendChild(searchInput);

    const layout = document.createElement('div');
    layout.className = 'wxt-api-capture__layout';
    panel.appendChild(layout);

    const listSection = document.createElement('div');
    listSection.className = 'wxt-api-capture__list';
    layout.appendChild(listSection);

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
      selectedRequestId = null;
      renderAll();
    });

    closeButton.addEventListener('click', () => {
      panelVisible = false;
      panel.hidden = true;
    });

    searchInput.addEventListener('input', () => {
      keyword = searchInput.value.trim().toLowerCase();
      renderList();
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
      renderHeaderState();
      renderTabButtons();
      renderList();
      renderDetail();
    }

    function renderHeaderState(): void {
      badge.textContent = String(state.requestCount);
      actionButton.classList.toggle('is-enabled', state.enabled);
      toggleCaptureButton.textContent = state.enabled ? '停止捕获' : '开始捕获';
    }

    function renderTabButtons(): void {
      for (const tab of tabButtons) {
        tab.button.classList.toggle('is-active', tab.key === selectedDetailTab);
      }
    }

    function renderList(): void {
      const requests = getSortedRequests().filter((request) => matchKeyword(request, keyword));
      listSection.innerHTML = '';

      if (requests.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'wxt-api-capture__empty';
        empty.textContent = keyword ? '没有匹配请求' : '暂无捕获请求';
        listSection.appendChild(empty);
        return;
      }

      for (const request of requests) {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'wxt-api-capture__item';
        if (request.id === selectedRequestId) {
          item.classList.add('is-active');
        }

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

        const duration = document.createElement('span');
        duration.className = 'wxt-api-capture__duration';
        duration.textContent = request.durationMs !== undefined ? `${request.durationMs}ms` : '-';
        item.appendChild(duration);

        item.addEventListener('click', () => {
          selectedRequestId = request.id;
          renderList();
          renderDetail();
        });

        listSection.appendChild(item);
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

    function getSortedRequests(): CapturedRequest[] {
      return Array.from(requestMap.values()).sort((a, b) => b.startTime - a.startTime);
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
    }

    .wxt-api-capture__header {
      height: 46px;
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
      border-bottom: 1px solid #e5e7eb;
      padding: 8px 12px;
      box-sizing: border-box;
    }

    .wxt-api-capture__toolbar > input {
      width: 100%;
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      padding: 6px 10px;
      font-size: 12px;
      box-sizing: border-box;
      outline: none;
    }

    .wxt-api-capture__layout {
      display: grid;
      grid-template-columns: 44% 56%;
      height: calc(100% - 95px);
    }

    .wxt-api-capture__list {
      border-right: 1px solid #e5e7eb;
      overflow: auto;
      background: #fff;
    }

    .wxt-api-capture__item {
      width: 100%;
      border: none;
      border-bottom: 1px solid #f1f5f9;
      background: #fff;
      display: grid;
      grid-template-columns: 58px 1fr 56px 72px;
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

    .wxt-api-capture__status,
    .wxt-api-capture__duration {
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
      display: grid;
      grid-template-rows: 42px 1fr;
      overflow: hidden;
      background: #fff;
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
