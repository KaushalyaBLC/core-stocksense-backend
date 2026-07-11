const axios = require('axios');
const cheerio = require('cheerio');

const SITE = 'bizenglish.adaderana.lk';
const TOP_NEWS_URL = `https://${SITE}/category/top-news/`;

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36';

const http = axios.create({
  timeout: 15000,
  headers: { 'User-Agent': USER_AGENT },
});

/** Strips query/hash and trailing slash so URLs dedupe reliably. */
function normalizeUrl(link) {
  let url = link.split('?')[0].split('#')[0];
  if (url.endsWith('/')) url = url.slice(0, -1);
  return url;
}

/** Fetches the top-news listing page and returns normalized article URLs. */
async function fetchTopNewsLinks() {
  const { data } = await http.get(TOP_NEWS_URL);
  const $ = cheerio.load(data);

  const links = new Set();
  $('a').each((i, el) => {
    const href = $(el).attr('href');
    if (!href) return;
    if (
      href.includes(SITE) &&
      !href.includes('/category/') &&
      !href.includes('/page/') &&
      !href.includes('/tag/') &&
      !href.includes('/author/') &&
      !href.includes('wp-json') &&
      !href.includes('replytocom')
    ) {
      links.add(normalizeUrl(href));
    }
  });

  return Array.from(links);
}

/** Scrapes a single article page. Returns null on failure. */
async function scrapeArticle(url) {
  try {
    const { data } = await http.get(url);
    const $ = cheerio.load(data);

    let title = $('.news-header h3').text().trim();
    if (!title) title = $('h1.entry-title').text().trim();
    if (!title) title = $('h1').text().trim();

    let date = $('.news-date').text().trim();
    if (!date) date = $('.entry-date').text().trim();
    if (!date) date = $('time').text().trim();

    $('.news-text script, .news-text style').remove();
    let content = $('.news-text').text().trim();
    if (!content) {
      $('.entry-content script, .entry-content style, .entry-content .sharedaddy').remove();
      content = $('.entry-content').text().trim();
    }
    if (!content) content = $('.story-text').text().trim();
    if (!content) content = $('article').text().trim();

    return { url, title, date, content };
  } catch (error) {
    const status = error.response?.status ? ` (HTTP ${error.response.status})` : '';
    console.error(`[news] ${new Date().toISOString()} - Failed to fetch article${status}: ${url} - ${error.message}`);
    return null;
  }
}

module.exports = { fetchTopNewsLinks, scrapeArticle, normalizeUrl, TOP_NEWS_URL };
