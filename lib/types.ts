export type CaptureMessage =
  | { type: 'CAPTURE_GET_STATE' }
  | { type: 'CAPTURE_START' }
  | { type: 'CAPTURE_STOP' }
  | { type: 'CAPTURE_TOGGLE' }
  | { type: 'CAPTURE_CLEAR' }
  | { type: 'CAPTURE_GET_REQUESTS' }
  | { type: 'CAPTURE_GET_REQUEST'; requestId: string };

export type CaptureHeader = {
  name: string;
  value: string;
};

export type CaptureBody = {
  text: string;
  base64Encoded?: boolean;
  isTruncated?: boolean;
  unavailableReason?: string;
};

export type CapturedRequest = {
  id: string;
  tabId: number;
  method: string;
  url: string;
  resourceType?: string;
  status?: number;
  statusText?: string;
  requestHeaders: CaptureHeader[];
  responseHeaders: CaptureHeader[];
  requestBody?: CaptureBody;
  responseBody?: CaptureBody;
  startTime: number;
  endTime?: number;
  durationMs?: number;
  encodedDataLength?: number;
  mimeType?: string;
  fromDiskCache?: boolean;
  fromServiceWorker?: boolean;
  errorText?: string;
};

export type CaptureState = {
  tabId: number;
  enabled: boolean;
  attached: boolean;
  requestCount: number;
};
