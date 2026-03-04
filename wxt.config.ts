import { defineConfig } from 'wxt';

export default defineConfig({
  manifest: {
    name: 'API Capture Inspector',
    description: 'Capture and inspect network requests per tab',
    permissions: ['debugger', 'storage', 'tabs', 'activeTab'],
    host_permissions: ['<all_urls>']
  }
});
