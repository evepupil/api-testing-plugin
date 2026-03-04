import type { CaptureBody, CaptureHeader, CaptureMessage, CapturedRequest, CaptureState } from '../lib/types';

const DEBUGGER_PROTOCOL_VERSION = '1.3';
const MAX_REQUESTS = 1000;
const MAX_BODY_CHARS = 1_000_000;

type TabSession = {
  tabId: number;
  enabled: boolean;
  attached: boolean;
  requests: Map<string, CapturedRequest>;
  order: string[];
};

export default defineBackground(() => {
  const sessions = new Map<number, TabSession>();

  chrome.runtime.onMessage.addListener((message: CaptureMessage, sender, sendResponse) => {
    const tabId = sender.tab?.id;
    if (tabId === undefined || tabId < 0) {
      sendResponse({ ok: false, error: 'No tab context available' });
      return false;
    }

    void handleMessage(message, tabId, sessions)
      .then((result) => sendResponse({ ok: true, ...result }))
      .catch((error: unknown) => {
        const msg = error instanceof Error ? error.message : String(error);
        sendResponse({ ok: false, error: msg });
      });

    return true;
  });

  chrome.debugger.onEvent.addListener((source, method, params) => {
    const tabId = source.tabId;
    if (tabId === undefined) {
      return;
    }
    const session = sessions.get(tabId);
    if (!session || !session.enabled) {
      return;
    }
    handleDebuggerEvent(session, method, params ?? {});
  });

  chrome.debugger.onDetach.addListener((source) => {
    const tabId = source.tabId;
    if (tabId === undefined) {
      return;
    }
    const session = sessions.get(tabId);
    if (!session) {
      return;
    }
    session.attached = false;
    session.enabled = false;
    emitState(tabId, session);
  });

  chrome.tabs.onRemoved.addListener((tabId) => {
    sessions.delete(tabId);
  });
});

async function handleMessage(
  message: CaptureMessage,
  tabId: number,
  sessions: Map<number, TabSession>
): Promise<Record<string, unknown>> {
  const session = getSession(sessions, tabId);

  if (message.type === 'CAPTURE_GET_STATE') {
    return { state: sessionToState(session) };
  }

  if (message.type === 'CAPTURE_START') {
    await ensureAttached(tabId, session);
    await sendDebuggerCommand(tabId, 'Network.enable');
    session.enabled = true;
    emitState(tabId, session);
    return { state: sessionToState(session) };
  }

  if (message.type === 'CAPTURE_STOP') {
    session.enabled = false;
    if (session.attached) {
      await safeDetach(tabId);
      session.attached = false;
    }
    emitState(tabId, session);
    return { state: sessionToState(session) };
  }

  if (message.type === 'CAPTURE_TOGGLE') {
    if (session.enabled) {
      session.enabled = false;
      if (session.attached) {
        await safeDetach(tabId);
        session.attached = false;
      }
    } else {
      await ensureAttached(tabId, session);
      await sendDebuggerCommand(tabId, 'Network.enable');
      session.enabled = true;
    }
    emitState(tabId, session);
    return { state: sessionToState(session) };
  }

  if (message.type === 'CAPTURE_CLEAR') {
    session.requests.clear();
    session.order = [];
    emitToTab(tabId, { type: 'CAPTURE_CLEARED', state: sessionToState(session) });
    emitState(tabId, session);
    return { state: sessionToState(session) };
  }

  if (message.type === 'CAPTURE_GET_REQUESTS') {
    const requests = session.order.map((id) => session.requests.get(id)).filter((item): item is CapturedRequest => Boolean(item));
    return { requests, state: sessionToState(session) };
  }

  if (message.type === 'CAPTURE_GET_REQUEST') {
    const request = session.requests.get(message.requestId) ?? null;
    return { request, state: sessionToState(session) };
  }

  return { state: sessionToState(session) };
}

function getSession(sessions: Map<number, TabSession>, tabId: number): TabSession {
  const existing = sessions.get(tabId);
  if (existing) {
    return existing;
  }
  const created: TabSession = {
    tabId,
    enabled: false,
    attached: false,
    requests: new Map<string, CapturedRequest>(),
    order: []
  };
  sessions.set(tabId, created);
  return created;
}

async function ensureAttached(tabId: number, session: TabSession): Promise<void> {
  if (session.attached) {
    return;
  }
  await attachDebugger(tabId);
  session.attached = true;
}

function sessionToState(session: TabSession): CaptureState {
  return {
    tabId: session.tabId,
    enabled: session.enabled,
    attached: session.attached,
    requestCount: session.order.length
  };
}

function handleDebuggerEvent(session: TabSession, method: string, params: Record<string, any> = {}): void {
  const tabId = session.tabId;

  if (method === 'Network.requestWillBeSent') {
    const requestId = String(params.requestId);
    const existing = session.requests.get(requestId);
    const baseRequest: CapturedRequest = existing ?? {
      id: requestId,
      tabId,
      method: params.request?.method ?? 'GET',
      url: params.request?.url ?? '',
      resourceType: params.type,
      requestHeaders: normalizeHeaders(params.request?.headers),
      responseHeaders: [],
      startTime: timestampToMs(params.timestamp),
      requestBody: params.request?.postData ? toBody(params.request.postData, false) : undefined
    };

    baseRequest.method = params.request?.method ?? baseRequest.method;
    baseRequest.url = params.request?.url ?? baseRequest.url;
    baseRequest.resourceType = params.type ?? baseRequest.resourceType;
    baseRequest.startTime = timestampToMs(params.timestamp);
    if (params.request?.headers) {
      baseRequest.requestHeaders = normalizeHeaders(params.request.headers);
    }
    if (params.request?.postData) {
      baseRequest.requestBody = toBody(params.request.postData, false);
    }

    upsertRequest(session, requestId, baseRequest);
    if (params.request?.hasPostData && !baseRequest.requestBody) {
      void fetchRequestBody(tabId, requestId, session);
    }
    emitRequest(tabId, session, baseRequest);
    return;
  }

  if (method === 'Network.requestWillBeSentExtraInfo') {
    const requestId = String(params.requestId);
    const request = session.requests.get(requestId);
    if (!request) {
      return;
    }
    if (params.headers) {
      request.requestHeaders = normalizeHeaders(params.headers);
      emitRequest(tabId, session, request);
    }
    return;
  }

  if (method === 'Network.responseReceived') {
    const requestId = String(params.requestId);
    const request = session.requests.get(requestId);
    if (!request) {
      return;
    }
    request.status = params.response?.status;
    request.statusText = params.response?.statusText;
    request.responseHeaders = normalizeHeaders(params.response?.headers);
    request.mimeType = params.response?.mimeType;
    request.fromDiskCache = params.response?.fromDiskCache;
    request.fromServiceWorker = params.response?.fromServiceWorker;
    emitRequest(tabId, session, request);
    return;
  }

  if (method === 'Network.responseReceivedExtraInfo') {
    const requestId = String(params.requestId);
    const request = session.requests.get(requestId);
    if (!request) {
      return;
    }
    if (params.headers) {
      request.responseHeaders = normalizeHeaders(params.headers);
    }
    if (typeof params.statusCode === 'number') {
      request.status = params.statusCode;
    }
    emitRequest(tabId, session, request);
    return;
  }

  if (method === 'Network.loadingFinished') {
    const requestId = String(params.requestId);
    const request = session.requests.get(requestId);
    if (!request) {
      return;
    }
    request.endTime = Date.now();
    request.durationMs = Math.max(0, request.endTime - request.startTime);
    request.encodedDataLength = params.encodedDataLength;
    emitRequest(tabId, session, request);
    void fetchResponseBody(tabId, requestId, session);
    return;
  }

  if (method === 'Network.loadingFailed') {
    const requestId = String(params.requestId);
    const request = session.requests.get(requestId);
    if (!request) {
      return;
    }
    request.endTime = Date.now();
    request.durationMs = Math.max(0, request.endTime - request.startTime);
    request.errorText = params.errorText ?? 'Request failed';
    emitRequest(tabId, session, request);
  }
}

function upsertRequest(session: TabSession, requestId: string, request: CapturedRequest): void {
  if (!session.requests.has(requestId)) {
    session.order.push(requestId);
  }
  session.requests.set(requestId, request);
  while (session.order.length > MAX_REQUESTS) {
    const oldest = session.order.shift();
    if (!oldest) {
      break;
    }
    session.requests.delete(oldest);
  }
}

async function fetchRequestBody(tabId: number, requestId: string, session: TabSession): Promise<void> {
  try {
    const result = await sendDebuggerCommand<{ postData?: string }>(tabId, 'Network.getRequestPostData', { requestId });
    if (!result.postData) {
      return;
    }
    const request = session.requests.get(requestId);
    if (!request) {
      return;
    }
    request.requestBody = toBody(result.postData, false);
    emitRequest(tabId, session, request);
  } catch {
    const request = session.requests.get(requestId);
    if (!request || request.requestBody) {
      return;
    }
    request.requestBody = {
      text: '',
      unavailableReason: 'Request body unavailable'
    };
    emitRequest(tabId, session, request);
  }
}

async function fetchResponseBody(tabId: number, requestId: string, session: TabSession): Promise<void> {
  try {
    const result = await sendDebuggerCommand<{ body: string; base64Encoded: boolean }>(tabId, 'Network.getResponseBody', { requestId });
    const request = session.requests.get(requestId);
    if (!request) {
      return;
    }
    request.responseBody = toBody(result.body ?? '', result.base64Encoded);
    emitRequest(tabId, session, request);
  } catch {
    const request = session.requests.get(requestId);
    if (!request || request.responseBody) {
      return;
    }
    request.responseBody = {
      text: '',
      unavailableReason: 'Response body unavailable'
    };
    emitRequest(tabId, session, request);
  }
}

function toBody(text: string, base64Encoded: boolean): CaptureBody {
  if (text.length <= MAX_BODY_CHARS) {
    return { text, base64Encoded };
  }
  return {
    text: text.slice(0, MAX_BODY_CHARS),
    base64Encoded,
    isTruncated: true
  };
}

function normalizeHeaders(input: unknown): CaptureHeader[] {
  if (!input) {
    return [];
  }
  if (Array.isArray(input)) {
    return input
      .map((item) => {
        const name = String((item as any).name ?? '');
        const value = String((item as any).value ?? '');
        return { name, value };
      })
      .filter((header) => header.name.length > 0);
  }
  if (typeof input === 'object') {
    return Object.entries(input as Record<string, unknown>).map(([name, value]) => ({
      name,
      value: String(value ?? '')
    }));
  }
  return [];
}

function timestampToMs(timestamp: unknown): number {
  if (typeof timestamp !== 'number' || Number.isNaN(timestamp)) {
    return Date.now();
  }
  return Math.round(timestamp * 1000);
}

function emitState(tabId: number, session: TabSession): void {
  emitToTab(tabId, {
    type: 'CAPTURE_STATE',
    state: sessionToState(session)
  });
}

function emitRequest(tabId: number, session: TabSession, request: CapturedRequest): void {
  emitToTab(tabId, {
    type: 'CAPTURE_UPDATED',
    request,
    state: sessionToState(session)
  });
}

function emitToTab(tabId: number, payload: Record<string, unknown>): void {
  chrome.tabs.sendMessage(tabId, payload, () => {
    chrome.runtime.lastError;
  });
}

function attachDebugger(tabId: number): Promise<void> {
  return new Promise((resolve, reject) => {
    chrome.debugger.attach({ tabId }, DEBUGGER_PROTOCOL_VERSION, () => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error(error.message));
        return;
      }
      resolve();
    });
  });
}

function safeDetach(tabId: number): Promise<void> {
  return new Promise((resolve) => {
    chrome.debugger.detach({ tabId }, () => {
      resolve();
    });
  });
}

function sendDebuggerCommand<T = unknown>(tabId: number, method: string, params?: Record<string, unknown>): Promise<T> {
  return new Promise((resolve, reject) => {
    chrome.debugger.sendCommand({ tabId }, method, params, (result) => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error(error.message));
        return;
      }
      resolve(result as T);
    });
  });
}
