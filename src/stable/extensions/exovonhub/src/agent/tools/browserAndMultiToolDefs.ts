import { BrowserDriverService } from '../browser/BrowserDriverService';

export const MULTI_FILE_AND_BROWSER_ALIASES: Record<string, string> = {
  multireadfiles: 'multiReadFiles',
  multi_read_files: 'multiReadFiles',
  readmultiplefiles: 'multiReadFiles',
  read_multiple_files: 'multiReadFiles',
  viewfiles: 'multiReadFiles',
  view_files: 'multiReadFiles',
  readfiles: 'multiReadFiles',
  read_files: 'multiReadFiles',
  multireplacefiles: 'multiReplaceFiles',
  multi_replace_files: 'multiReplaceFiles',
  multieditfiles: 'multiReplaceFiles',
  multi_edit_files: 'multiReplaceFiles',
  editmultiplefiles: 'multiReplaceFiles',
  edit_multiple_files: 'multiReplaceFiles',
  browsernavigate: 'browserNavigate',
  browser_navigate: 'browserNavigate',
  navigatetourl: 'browserNavigate',
  openbrowserpreview: 'openBrowserPreview',
  open_browser_preview: 'openBrowserPreview',
  browserclick: 'browserClick',
  browser_click: 'browserClick',
  clickelement: 'browserClick',
  click_element: 'browserClick',
  browsertype: 'browserType',
  browser_type: 'browserType',
  browserfill: 'browserType',
  browser_fill: 'browserType',
  typeinbrowser: 'browserType',
  type_in_browser: 'browserType',
  browsermovecursor: 'browserMoveCursor',
  browser_move_cursor: 'browserMoveCursor',
  browserhover: 'browserMoveCursor',
  browser_hover: 'browserMoveCursor',
  movecursor: 'browserMoveCursor',
  move_cursor: 'browserMoveCursor',
  browserscroll: 'browserScroll',
  browser_scroll: 'browserScroll',
  scrollbrowser: 'browserScroll',
  scroll_browser: 'browserScroll',
  browserpresskey: 'browserPressKey',
  browser_press_key: 'browserPressKey',
  presskey: 'browserPressKey',
  press_key: 'browserPressKey',
  browserreadpage: 'browserReadPage',
  browser_read_page: 'browserReadPage',
  browsersnapshot: 'browserReadPage',
  browser_snapshot: 'browserReadPage',
  readbrowserpage: 'browserReadPage',
  read_browser_page: 'browserReadPage',
  browserwait: 'browserWait',
  browser_wait: 'browserWait',
  waitbrowser: 'browserWait',
  wait_browser: 'browserWait',
  browserscreenshot: 'browserScreenshot',
  browser_screenshot: 'browserScreenshot',
  takescreenshot: 'browserScreenshot',
  take_screenshot: 'browserScreenshot',
  capturescreenshot: 'browserScreenshot',
  capture_screenshot: 'browserScreenshot',
  screenshot: 'browserScreenshot',
  renderhtml: 'renderHtml',
  render_html: 'renderHtml',
  showhtml: 'renderHtml',
  show_html: 'renderHtml',
  displayhtml: 'renderHtml',
  display_html: 'renderHtml',
  previewhtml: 'renderHtml',
  preview_html: 'renderHtml',
  createhtml: 'renderHtml',
  create_html: 'renderHtml',
  writehtml: 'renderHtml',
  write_html: 'renderHtml',
  renderwidget: 'renderHtml',
  render_widget: 'renderHtml',
  showwidget: 'renderHtml',
  show_widget: 'renderHtml',
  generativeui: 'renderHtml',
  generative_ui: 'renderHtml',
  renderui: 'renderHtml',
  render_ui: 'renderHtml',
  showpreview: 'renderHtml',
  show_preview: 'renderHtml',
  highlightbrowserelement: 'highlightBrowserElement',
  highlight_browser_element: 'highlightBrowserElement',
};

export const EXTRA_TOOL_REGISTRY_ENTRIES = [
  { name: 'multiReadFiles', category: 'read', description: 'Reads multiple workspace files (with optional per-file startLine/endLine ranges) in one batch.' },
  { name: 'multiReplaceFiles', category: 'write', description: 'Applies batched replacements across multiple files or multiple non-adjacent chunks atomically per file.' },
  { name: 'browserNavigate', category: 'browser', description: 'Opens or navigates the live Simple Browser preview with animated agent cursor control.' },
  { name: 'browserClick', category: 'browser', description: 'Moves the live agent cursor and clicks an element in Simple Browser by selector, text, or coordinates.' },
  { name: 'browserType', category: 'browser', description: 'Moves the live agent cursor to an input in Simple Browser and types/fills text with optional Enter submit.' },
  { name: 'browserMoveCursor', category: 'browser', description: 'Moves and hovers the live agent cursor smoothly over a target element or coordinates in Simple Browser.' },
  { name: 'browserScroll', category: 'browser', description: 'Scrolls the page or a scrollable container inside Simple Browser smoothly.' },
  { name: 'browserPressKey', category: 'browser', description: 'Dispatches a keyboard key press (Enter, Escape, Tab, ArrowDown, etc.) in Simple Browser.' },
  { name: 'browserReadPage', category: 'browser', description: 'Reads live DOM snapshot, interactive elements with CSS selectors, visible text, URL, title, and console errors from Simple Browser.' },
  { name: 'browserWait', category: 'browser', description: 'Waits for a selector to appear or a short delay in Simple Browser.' },
  { name: 'browserScreenshot', category: 'browser', description: 'Captures a PNG screenshot of the live Simple Browser preview (supports optional delaySeconds timer capture and CSS selector cropping) and passes it to vision-capable models.' },
  { name: 'renderHtml', category: 'browser', description: 'Renders raw HTML/CSS/JS/Canvas widgets live on screen inside Simple Browser without writing workspace files.' },
];

export const MULTI_FILE_AND_BROWSER_DECLARATIONS = [
  {
    name: 'multiReadFiles',
    description: 'Read multiple files (optionally with per-file startLine/endLine ranges) in a single batched call.',
    parameters: {
      type: 'OBJECT' as any,
      properties: {
        files: {
          type: 'ARRAY' as any,
          description: 'List of file paths or { relativePath, startLine?, endLine? } objects to read.',
          items: {
            type: 'OBJECT' as any,
            properties: {
              relativePath: { type: 'STRING' as any, description: 'Workspace-relative file path' },
              startLine: { type: 'INTEGER' as any, description: 'Optional 1-indexed start line' },
              endLine: { type: 'INTEGER' as any, description: 'Optional 1-indexed end line' },
            },
          },
        },
      },
      required: ['files'],
    },
  },
  {
    name: 'multiReplaceFiles',
    description: 'Apply multiple replacements across one or several files atomically per file using line ranges (startLine/endLine) or fuzzy search blocks (targetContent/searchBlock -> replacementContent).',
    parameters: {
      type: 'OBJECT' as any,
      properties: {
        edits: {
          type: 'ARRAY' as any,
          description: 'Array of file edit objects or multi-chunk edits.',
          items: {
            type: 'OBJECT' as any,
            properties: {
              relativePath: { type: 'STRING' as any, description: 'Workspace-relative target file path' },
              startLine: { type: 'INTEGER' as any, description: 'Optional 1-indexed start line' },
              endLine: { type: 'INTEGER' as any, description: 'Optional 1-indexed end line' },
              targetContent: { type: 'STRING' as any, description: 'Optional code block to match instead of line numbers' },
              replacementContent: { type: 'STRING' as any, description: 'Replacement code content' },
              chunks: {
                type: 'ARRAY' as any,
                description: 'Optional list of non-adjacent chunks inside the same file',
                items: {
                  type: 'OBJECT' as any,
                  properties: {
                    startLine: { type: 'INTEGER' as any, description: '1-indexed start line' },
                    endLine: { type: 'INTEGER' as any, description: '1-indexed end line' },
                    targetContent: { type: 'STRING' as any, description: 'Optional code snippet to match instead of line numbers' },
                    replacementContent: { type: 'STRING' as any, description: 'Replacement code content' },
                  },
                },
              },
            },
          },
        },
      },
      required: ['edits'],
    },
  },
  {
    name: 'browserNavigate',
    description: 'Open or navigate the built-in Simple Browser preview to a URL (localhost or http/https) with live animated agent cursor control.',
    parameters: {
      type: 'OBJECT' as any,
      properties: {
        url: { type: 'STRING' as any, description: 'Target URL to open, e.g. "http://localhost:3000"' },
      },
      required: ['url'],
    },
  },
  {
    name: 'browserClick',
    description: 'Move the live agent cursor to an element in Simple Browser and click it by CSS selector, visible text, or viewport coordinates.',
    parameters: {
      type: 'OBJECT' as any,
      properties: {
        selector: { type: 'STRING' as any, description: 'CSS selector of element to click' },
        text: { type: 'STRING' as any, description: 'Visible button/link text fallback if selector omitted' },
        x: { type: 'NUMBER' as any, description: 'Optional viewport X coordinate' },
        y: { type: 'NUMBER' as any, description: 'Optional viewport Y coordinate' },
        doubleClick: { type: 'BOOLEAN' as any, description: 'Perform double-click when true' },
        label: { type: 'STRING' as any, description: 'Optional cursor label badge override' },
      },
      required: [],
    },
  },
  {
    name: 'browserType',
    description: 'Focus an input/textarea/contentEditable in Simple Browser with the live agent cursor and type text into it.',
    parameters: {
      type: 'OBJECT' as any,
      properties: {
        selector: { type: 'STRING' as any, description: 'CSS selector of input/textarea' },
        text: { type: 'STRING' as any, description: 'Text to type into the field (alias: value)' },
        value: { type: 'STRING' as any, description: 'Text value to fill into the field' },
        clearFirst: { type: 'BOOLEAN' as any, description: 'Clear existing input value first (default true)' },
        pressEnter: { type: 'BOOLEAN' as any, description: 'Dispatch Enter key after typing' },
      },
      required: [],
    },
  },
  {
    name: 'browserMoveCursor',
    description: 'Move and hover the live Astrolabe agent cursor smoothly onto an element or viewport coordinate in Simple Browser.',
    parameters: {
      type: 'OBJECT' as any,
      properties: {
        selector: { type: 'STRING' as any, description: 'CSS selector to hover' },
        text: { type: 'STRING' as any, description: 'Visible element text to hover' },
        x: { type: 'NUMBER' as any, description: 'Viewport X coordinate' },
        y: { type: 'NUMBER' as any, description: 'Viewport Y coordinate' },
        label: { type: 'STRING' as any, description: 'Status pill text shown beside cursor' },
      },
      required: [],
    },
  },
  {
    name: 'browserScroll',
    description: 'Scroll the Simple Browser page or a specific container smoothly.',
    parameters: {
      type: 'OBJECT' as any,
      properties: {
        direction: { type: 'STRING' as any, description: '"down", "up", "top", or "bottom"' },
        amount: { type: 'INTEGER' as any, description: 'Pixel distance to scroll (default 480)' },
        selector: { type: 'STRING' as any, description: 'Optional element selector to scroll into view' },
      },
      required: [],
    },
  },
  {
    name: 'browserPressKey',
    description: 'Send a keyboard key press (Enter, Escape, Tab, ArrowDown, etc.) to the active element in Simple Browser.',
    parameters: {
      type: 'OBJECT' as any,
      properties: {
        key: { type: 'STRING' as any, description: 'Key name (e.g. "Enter", "Escape", "Tab", "ArrowDown")' },
        selector: { type: 'STRING' as any, description: 'Optional selector to focus before pressing key' },
      },
      required: ['key'],
    },
  },
  {
    name: 'browserReadPage',
    description: 'Inspect the running Simple Browser page DOM: returns URL, title, interactive elements with selectors, visible text, and runtime console errors.',
    parameters: {
      type: 'OBJECT' as any,
      properties: {
        maxTextChars: { type: 'INTEGER' as any, description: 'Max visible text characters to return (default 4000)' },
      },
      required: [],
    },
  },
  {
    name: 'browserWait',
    description: 'Wait for a CSS selector to appear in Simple Browser or wait a given delay in milliseconds.',
    parameters: {
      type: 'OBJECT' as any,
      properties: {
        selector: { type: 'STRING' as any, description: 'Optional CSS selector to wait for' },
        ms: { type: 'INTEGER' as any, description: 'Optional delay in milliseconds (default 800)' },
        timeoutMs: { type: 'INTEGER' as any, description: 'Selector wait timeout in milliseconds (default 5000)' },
      },
      required: [],
    },
  },
  {
    name: 'browserScreenshot',
    description: 'Capture a PNG screenshot of the live Simple Browser preview (optionally after a delaySeconds countdown timer or cropped to a CSS selector) and save it to .exovon/screenshots/.',
    parameters: {
      type: 'OBJECT' as any,
      properties: {
        delaySeconds: { type: 'NUMBER' as any, description: 'Optional countdown timer in seconds before capturing (0-120s), useful to capture animations or delayed states' },
        selector: { type: 'STRING' as any, description: 'Optional CSS selector to crop the screenshot to a specific element or canvas' },
        savePath: { type: 'STRING' as any, description: 'Optional workspace-relative PNG output path' },
        openInEditor: { type: 'BOOLEAN' as any, description: 'Open saved PNG preview in editor tab when true' },
        captureMode: { type: 'STRING' as any, description: 'Optional capture mode: "auto" (default native pixel + live DOM fallback), "native", or "liveDom"' },
      },
      required: [],
    },
  },
  {
    name: 'renderHtml',
    description: 'Render self-contained HTML/CSS/JS/Canvas/SVG live on screen in Simple Browser immediately without creating workspace files.',
    parameters: {
      type: 'OBJECT' as any,
      properties: {
        title: { type: 'STRING' as any, description: 'Title for the rendered HTML preview' },
        html: { type: 'STRING' as any, description: 'Complete HTML document or HTML/CSS/JS fragment to render live' },
      },
      required: ['html'],
    },
  },
];

export const BROWSER_DRIVER_TOOL_NAMES = new Set([
  'openBrowserPreview',
  'browserNavigate',
  'highlightBrowserElement',
  'browserClick',
  'browserType',
  'browserMoveCursor',
  'browserScroll',
  'browserPressKey',
  'browserReadPage',
  'browserWait',
  'browserScreenshot',
  'renderHtml',
]);

export interface BrowserToolExecutionResult {
  text: string;
  imageAttachment?: {
    mimeType: string;
    data: string;
    relativePath: string;
  };
}

export async function executeBrowserToolWithMedia(
  driver: BrowserDriverService,
  toolName: string,
  args: Record<string, any>,
): Promise<BrowserToolExecutionResult> {
  if (toolName === 'browserScreenshot') {
    const res = await driver.screenshot({
      delaySeconds: args.delaySeconds !== undefined ? Number(args.delaySeconds) : undefined,
      afterSeconds: args.afterSeconds !== undefined ? Number(args.afterSeconds) : (args.waitSeconds !== undefined ? Number(args.waitSeconds) : undefined),
      selector: args.selector,
      savePath: args.savePath || args.outputPath,
      openInEditor: Boolean(args.openInEditor),
      captureMode: args.captureMode,
    });
    if (!res.ok || !res.base64Data) {
      return { text: JSON.stringify(res, null, 2) };
    }
    const { base64Data, ...meta } = res;
    return {
      text: JSON.stringify(meta, null, 2),
      imageAttachment: {
        mimeType: 'image/png',
        data: base64Data,
        relativePath: meta.relativePath || '',
      },
    };
  }
  if (toolName === 'renderHtml') {
    const html = String(args.html ?? args.code ?? args.content ?? args.markup ?? '');
    const title = String(args.title || 'Astrolabe Live HTML Preview');
    const res = await driver.renderHtml({ title, html });
    return { text: JSON.stringify(res, null, 2) };
  }
  return { text: await executeBrowserTool(driver, toolName, args) };
}

export async function executeBrowserTool(
  driver: BrowserDriverService,
  toolName: string,
  args: Record<string, any>,
): Promise<string> {
  if (toolName === 'openBrowserPreview' || toolName === 'browserNavigate') {
    const url = String(args.url || args.targetUrl || args.href || '').trim();
    if (!url) return 'Error: Missing url parameter.';
    const res = await driver.openOrNavigate(url, { preserveFocus: true });
    return JSON.stringify(res, null, 2);
  }
  if (toolName === 'highlightBrowserElement') {
    const selector = String(args.selector || '').trim();
    if (!selector) return 'Error: Missing selector parameter.';
    const res = await driver.highlight({ selector, label: args.label });
    return JSON.stringify(res, null, 2);
  }
  if (toolName === 'browserClick') {
    const res = await driver.click({
      selector: args.selector,
      text: args.text,
      x: args.x !== undefined ? Number(args.x) : undefined,
      y: args.y !== undefined ? Number(args.y) : undefined,
      doubleClick: Boolean(args.doubleClick),
      label: args.label,
    });
    return JSON.stringify(res, null, 2);
  }
  if (toolName === 'browserType') {
    const typedValue = args.value !== undefined
      ? String(args.value)
      : args.text !== undefined
        ? String(args.text)
        : '';
    const res = await driver.type({
      selector: args.selector,
      text: args.targetText,
      x: args.x !== undefined ? Number(args.x) : undefined,
      y: args.y !== undefined ? Number(args.y) : undefined,
      value: typedValue,
      clearFirst: args.clearFirst !== false,
      pressEnter: Boolean(args.pressEnter ?? args.submit),
      label: args.label,
    });
    return JSON.stringify(res, null, 2);
  }
  if (toolName === 'browserMoveCursor') {
    const res = await driver.moveCursor({
      selector: args.selector,
      text: args.text,
      x: args.x !== undefined ? Number(args.x) : undefined,
      y: args.y !== undefined ? Number(args.y) : undefined,
      label: args.label,
    });
    return JSON.stringify(res, null, 2);
  }
  if (toolName === 'browserScroll') {
    const res = await driver.scroll({
      direction: args.direction,
      amount: args.amount !== undefined ? Number(args.amount) : undefined,
      selector: args.selector,
      containerSelector: args.containerSelector,
    });
    return JSON.stringify(res, null, 2);
  }
  if (toolName === 'browserPressKey') {
    const key = String(args.key || 'Enter');
    const res = await driver.pressKey({ key, selector: args.selector });
    return JSON.stringify(res, null, 2);
  }
  if (toolName === 'browserReadPage') {
    const res = await driver.readPage({
      maxTextChars: args.maxTextChars !== undefined ? Number(args.maxTextChars) : undefined,
    });
    return JSON.stringify(res, null, 2);
  }
  if (toolName === 'browserWait') {
    const res = await driver.wait({
      selector: args.selector,
      ms: args.ms !== undefined ? Number(args.ms) : undefined,
      timeoutMs: args.timeoutMs !== undefined ? Number(args.timeoutMs) : undefined,
    });
    return JSON.stringify(res, null, 2);
  }
  return `Error: Unknown browser tool "${toolName}".`;
}
