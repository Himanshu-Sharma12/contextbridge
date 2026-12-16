/**
 * ContextBridge Chrome Extension — Content Script
 * Injected into AI chat pages (ChatGPT, Claude, Gemini, Cursor) to:
 * 1. Detect the AI platform and extract conversation context
 * 2. Inject ContextBridge context packages into the AI chat
 * 3. Report working state (file changes, test results) back to ContextBridge
 */

// Platform detection
const PLATFORMS = {
  chatgpt: {
    match: ['chatgpt.com', 'chat.openai.com'],
    messageSelector: '[data-message-author-role="assistant"], [data-message-author-role="user"]',
    inputSelector: '#prompt-textarea',
    sendSelector: 'button[data-testid="send-button"]',
  },
  claude: {
    match: 'claude.ai',
    messageSelector: '.conversation-turn',
    inputSelector: '.public-DraftStyleDefault-livereS .public-DraftStyleDefault-block',
    sendSelector: 'button[aria-label="Send message"]',
  },
  gemini: {
    match: 'gemini.google.com',
    messageSelector: '.model-response',
    inputSelector: '.mat-mdc-text-area',
    sendSelector: 'button[aria-label="Send message"]',
  },
  cursor: {
    match: ['cursor.sh', 'cursor.com'],
    messageSelector: '.message',
    inputSelector: 'textarea',
    sendSelector: 'button[type="submit"]',
  },
};

let currentPlatform = null;
let platformConfig = null;

/**
 * Detect which AI platform the current page is.
 */
function detectPlatform() {
  const hostname = window.location.hostname;
  for (const [key, config] of Object.entries(PLATFORMS)) {
    const matches = Array.isArray(config.match) ? config.match : [config.match];
    if (matches.includes(hostname)) {
      currentPlatform = key;
      platformConfig = config;
      return key;
    }
  }
  return null;
}

/**
 * Extract conversation context from the current AI chat page.
 * Returns an object with messages, platform, and metadata.
 */
function extractConversationContext() {
  if (!platformConfig) return null;

  const messages = [];
  const messageElements = document.querySelectorAll(platformConfig.messageSelector);

  messageElements.forEach((el) => {
    const text = el.innerText || el.textContent || '';
    if (text.trim().length > 0) {
      // Try to determine role from element classes or attributes
      let role = 'user';
      if (el.classList.contains('assistant') || el.getAttribute('data-message-author-role') === 'assistant') {
        role = 'assistant';
      } else if (el.classList.contains('model') || el.getAttribute('data-message-author-role') === 'model') {
        role = 'assistant';
      }
      messages.push({ role, content: text.trim() });
    }
  });

  return {
    platform: currentPlatform,
    url: window.location.href,
    messages,
    timestamp: new Date().toISOString(),
    messageCount: messages.length,
  };
}

/**
 * Inject ContextBridge context package into the AI chat input area.
 * This adds a "ContextBridge" button or directly inserts context into the input.
 */
function injectContextPackage(contextText) {
  if (!platformConfig || !contextText) return false;

  const inputEl = document.querySelector(platformConfig.inputSelector);
  if (!inputEl || (inputEl.tagName !== 'TEXTAREA' && !inputEl.isContentEditable)) return false;

  // Create a ContextBridge button if it doesn't exist
  let cbButton = document.getElementById('cb-inject-button');
  if (!cbButton) {
    cbButton = document.createElement('button');
    cbButton.type = 'button';
    cbButton.id = 'cb-inject-button';
    cbButton.style.cssText = `
      position: fixed;
      z-index: 10000;
      background: #4f46e5;
      color: white;
      border: none;
      border-radius: 6px;
      padding: 6px 12px;
      font-size: 12px;
      font-family: -apple-system, BlinkMacSystemFont, sans-serif;
      cursor: pointer;
      box-shadow: 0 2px 4px rgba(0,0,0,0.2);
    `;

    document.body.appendChild(cbButton);
  }

  const rect = inputEl.getBoundingClientRect();
  cbButton.style.top = Math.max(0, rect.top - 35) + 'px';
  cbButton.style.left = rect.left + 'px';
  cbButton.textContent = '🌉 ContextBridge';
  cbButton.onclick = () => {
    const composer = document.querySelector(platformConfig.inputSelector);
    if (composer?.tagName === 'TEXTAREA') {
      composer.value += '\n\n' + contextText;
    } else if (composer?.isContentEditable) {
      composer.append(document.createTextNode('\n\n' + contextText));
    } else {
      return;
    }
    composer.dispatchEvent(new Event('input', { bubbles: true }));
    cbButton.remove();
  };
  return true;
}

/**
 * Listen for messages from background script or popup.
 */
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  (async () => {
    try {
      switch (request.action) {
        case 'extract.context': {
          const context = extractConversationContext();
          sendResponse({ success: true, context });
          break;
        }

        case 'inject.context': {
          const success = injectContextPackage(request.contextText);
          sendResponse(success ? { success } : { success, error: 'No chat composer found.' });
          break;
        }

        case 'report.working.state': {
          // Report to ContextBridge API via background script (auth required)
          chrome.runtime.sendMessage({
            action: 'working-state.ingest',
            ...request.data,
          }, (resp) => {
            sendResponse(resp || { success: false, error: 'No response from background' });
          });
          break;
        }

        case 'platform.detect': {
          sendResponse({ success: true, platform: currentPlatform, config: platformConfig });
          break;
        }

        default:
          throw new Error(`Unknown action: ${request.action}`);
      }
    } catch (err) {
      sendResponse({ success: false, error: err.message });
    }
  })();

  return true;
});

/**
 * Initialize on page load.
 */
detectPlatform();
