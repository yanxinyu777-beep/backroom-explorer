import { chromium } from 'playwright';
import { completeText } from './glm.js';

const BASE_URL = 'https://backrooms.miraheze.org';
const BROWSER_TIMEOUT_MS = 15000;
const TRANSLATION_TIMEOUT_MS = 30000;

function createDeadlineSignal(parentSignal, timeoutMs, reason) {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error(reason)),
    Math.max(1000, Number(timeoutMs) || 1000),
  );
  const signal = parentSignal
    ? AbortSignal.any([parentSignal, controller.signal])
    : controller.signal;
  return { signal, dispose: () => clearTimeout(timer) };
}

let browserInstance = null;
let browserContext = null;

async function getBrowser() {
  if (!browserInstance || !browserInstance.isConnected()) {
    browserInstance = await chromium.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });
    browserContext = await browserInstance.newContext({
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    });
  }
  return browserContext;
}

export async function closeBrowser() {
  if (browserInstance) {
    await browserInstance.close();
    browserInstance = null;
    browserContext = null;
  }
}

/**
 * 从 Miraheze 抓取层级数据（英文）
 */
export async function fetchMirahezeLevelData(slug, options = {}) {
  const deadline = createDeadlineSignal(
    options?.signal,
    Math.min(BROWSER_TIMEOUT_MS, Number(options?.timeoutMs) || BROWSER_TIMEOUT_MS),
    'miraheze_fetch_timeout',
  );
  const signal = deadline.signal;
  signal?.throwIfAborted?.();

  const url = `${BASE_URL}/wiki/${slugToMirahezePath(slug)}`;
  console.log(`[miraheze] Fetching ${url}`);

  const context = await getBrowser();
  signal?.throwIfAborted?.();
  const page = await context.newPage();

  try {
    await page.goto(url, {
      waitUntil: 'domcontentloaded',
      timeout: Math.min(BROWSER_TIMEOUT_MS, Number(options?.timeoutMs) || BROWSER_TIMEOUT_MS),
    });

    signal?.throwIfAborted?.();

    // 提取页面数据
    const data = await page.evaluate(() => {
      const content = document.querySelector('.mw-parser-output');
      if (!content) return { error: 'No content found' };

      // 提取标题
      const h1 = document.querySelector('h1');
      const title = h1?.textContent.trim() || '';

      // 提取主描述（第一个 section 的内容）
      const firstSection = content.querySelector('section.citizen-section');
      let mainDescription = '';
      if (firstSection) {
        const paragraphs = Array.from(firstSection.querySelectorAll('p'));
        mainDescription = paragraphs
          .map(p => p.textContent.trim())
          .filter(t => t.length > 50)
          .join('\n\n');
      }

      // 提取各章节内容
      const sections = {};
      const headings = Array.from(content.querySelectorAll('.mw-heading2, .mw-heading3'));

      for (const heading of headings) {
        const sectionTitle = heading.textContent.trim().replace(/\[edit.*?\]/g, '');

        // 找对应的 section 容器（紧跟在 heading 后面）
        const sectionContainer = heading.nextElementSibling;
        if (!sectionContainer || !sectionContainer.classList.contains('citizen-section')) {
          continue;
        }

        // 提取 section 里的所有段落和列表
        const paragraphs = Array.from(sectionContainer.querySelectorAll('p'));
        const lists = Array.from(sectionContainer.querySelectorAll('ul, ol'));
        const h3s = Array.from(sectionContainer.querySelectorAll('h3'));

        let sectionText = '';

        // 收集段落
        for (const p of paragraphs) {
          const text = p.textContent.trim();
          if (text.length > 20) {
            sectionText += text + '\n\n';
          }
        }

        // 收集列表
        for (const list of lists) {
          const items = Array.from(list.querySelectorAll('li'));
          for (const item of items) {
            sectionText += '- ' + item.textContent.trim() + '\n';
          }
          sectionText += '\n';
        }

        if (sectionText.trim()) {
          sections[sectionTitle] = sectionText.trim();
        }
      }

      return {
        title,
        mainDescription: mainDescription.trim(),
        sections,
      };
    });

    if (data.error) {
      throw new Error(`Failed to extract Miraheze data: ${data.error}`);
    }

    return data;
  } finally {
    await page.close();
    deadline.dispose();
  }
}

/**
 * 翻译层级数据（英文 → 中文）
 */
export async function translateLevelData(englishData, options = {}) {
  const deadline = createDeadlineSignal(
    options?.signal,
    Math.min(TRANSLATION_TIMEOUT_MS, Number(options?.timeoutMs) || TRANSLATION_TIMEOUT_MS),
    'miraheze_translation_timeout',
  );
  const signal = deadline.signal;
  signal?.throwIfAborted?.();

  const { title, mainDescription, sections } = englishData;

  // 构建翻译 prompt
  const contentToTranslate = [
    `# ${title}`,
    mainDescription,
    ...Object.entries(sections).map(([sectionTitle, text]) =>
      `## ${sectionTitle}\n${text}`
    ),
  ].join('\n\n');

  console.log(`[miraheze] Translating ${contentToTranslate.length} chars`);

  try {
    const translated = await completeText({
      system: '你是专业的英文到中文翻译专家。翻译时保持原文的段落结构、专有名词（如 Level 0、The Backrooms）不翻译。输出纯翻译文本，不要添加任何解释。',
      user: `请将以下 Backrooms wiki 内容翻译成中文，保持 Markdown 格式：\n\n${contentToTranslate}`,
      maxTokens: 4000,
      temperature: 0.3,
      signal,
    });

    return parseTranslatedContent(translated, title);
  } catch (error) {
    console.error('[miraheze] Translation failed:', error.message);
    throw new Error(`Translation failed: ${error.message}`);
  } finally {
    deadline.dispose();
  }
}

/**
 * 解析翻译后的文本，提取结构
 */
function parseTranslatedContent(translated, originalTitle) {
  const lines = translated.split('\n');
  let summary = '';
  const blocks = [];
  let currentBlock = { type: 'paragraph', content: '' };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (currentBlock.content) {
        blocks.push({ ...currentBlock });
        currentBlock = { type: 'paragraph', content: '' };
      }
      continue;
    }

    // 跳过主标题（# Level 0）
    if (trimmed.startsWith('# ')) {
      continue;
    }

    // 识别章节标题
    if (trimmed.startsWith('## ')) {
      if (currentBlock.content) {
        blocks.push({ ...currentBlock });
      }
      currentBlock = { type: 'heading', content: trimmed.replace(/^##\s*/, '') };
      blocks.push({ ...currentBlock });
      currentBlock = { type: 'paragraph', content: '' };
      continue;
    }

    // 累积段落内容
    if (currentBlock.content) {
      currentBlock.content += ' ' + trimmed;
    } else {
      currentBlock.content = trimmed;
    }
  }

  if (currentBlock.content) {
    blocks.push(currentBlock);
  }

  // 前几个段落作为 summary
  const summaryBlocks = blocks.filter(b => b.type === 'paragraph').slice(0, 3);
  summary = summaryBlocks.map(b => b.content).join(' ');

  return { summary, blocks };
}

/**
 * 将 slug（如 'level-0'）转换为 Miraheze 路径（如 'Level_0'）
 */
function slugToMirahezePath(slug) {
  // level-0 → Level_0
  // level-c-150 → Level_C-150
  const normalized = slug.toLowerCase();
  if (normalized.startsWith('level-')) {
    const suffix = slug.slice(6); // 去掉 'level-'
    const parts = suffix.split('-');
    if (parts.length === 1) {
      return `Level_${parts[0]}`;
    }
    // level-c-150 → Level_C-150
    return `Level_${parts[0].toUpperCase()}-${parts.slice(1).join('-')}`;
  }
  // 其他情况保持原样，首字母大写
  return slug.charAt(0).toUpperCase() + slug.slice(1).replace(/-/g, '_');
}
