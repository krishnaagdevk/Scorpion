const fs = require('fs');
const os = require('os');
const path = require('path');
const screenshot = require('screenshot-desktop');

let nativeImage = null;
try {
  nativeImage = require('electron')?.nativeImage || null;
} catch (_) {
  nativeImage = null;
}

const MAX_VISION_IMAGE_WIDTH = 1280;
const VISION_JPEG_QUALITY = 82;

function createScreenshotManager({
  app,
  getMainWindow,
  getAppEnvironment,
  sendToRenderer,
  onScreenshotCaptured
}) {
  let screenshots = [];
  let screenshotSequence = 0;
  let screenshotInProgress = false;

  function nextScreenshotId() {
    screenshotSequence += 1;
    return `ss-${Date.now()}-${screenshotSequence}`;
  }

  function normalizeScreenshotEntry(entry) {
    if (!entry) return null;

    if (typeof entry === 'string') {
      return {
        id: null,
        path: entry,
        timestamp: null
      };
    }

    if (typeof entry.path === 'string') {
      return {
        id: typeof entry.id === 'string' ? entry.id : null,
        path: entry.path,
        timestamp: typeof entry.timestamp === 'string' ? entry.timestamp : null
      };
    }

    return null;
  }

  function getScreenshotsDir() {
    return app?.isPackaged
      ? path.join(app.getPath('userData'), 'captures')
      : path.join(os.tmpdir(), 'app-captures');
  }

  function ensureScreenshotsDir() {
    const screenshotsDir = getScreenshotsDir();
    if (!fs.existsSync(screenshotsDir)) {
      fs.mkdirSync(screenshotsDir, { recursive: true, mode: 0o700 });
    }
    return screenshotsDir;
  }

  function cleanupScreenshotFile(entry) {
    const normalizedEntry = normalizeScreenshotEntry(entry);
    if (normalizedEntry && fs.existsSync(normalizedEntry.path)) {
      fs.unlinkSync(normalizedEntry.path);
    }
  }

  async function takeStealthScreenshot() {
    if (screenshotInProgress) {
      console.log('Screenshot already in progress, skipping');
      return null;
    }

    const mainWindow = getMainWindow();
    const appEnvironment = getAppEnvironment();

    if (!mainWindow || mainWindow.isDestroyed()) {
      throw new Error('Main window not available');
    }

    screenshotInProgress = true;
    const currentOpacity = mainWindow.getOpacity();
    try {
      console.log('Taking stealth screenshot...');
      const screenshotDelay = appEnvironment?.screenshotDelay || 300;

      mainWindow.setOpacity(0.01);
      await new Promise((resolve) => setTimeout(resolve, screenshotDelay));

      const screenshotsDir = ensureScreenshotsDir();
      const screenshotPath = path.join(screenshotsDir, `capture-${Date.now()}.png`);

      await screenshot({ filename: screenshotPath });

      const screenshotEntry = {
        id: nextScreenshotId(),
        path: screenshotPath,
        timestamp: new Date().toISOString()
      };

      screenshots.push(screenshotEntry);
      if (screenshots.length > appEnvironment.maxScreenshots) {
        cleanupScreenshotFile(screenshots.shift());
      }

      mainWindow.setOpacity(currentOpacity);

      console.log(`Screenshot captured (total: ${screenshots.length})`);

      sendToRenderer('screenshot-taken-stealth', {
        count: screenshots.length,
        screenshotId: screenshotEntry.id,
        timestamp: screenshotEntry.timestamp
      });

      if (typeof onScreenshotCaptured === 'function') {
        Promise.resolve()
          .then(() => onScreenshotCaptured(screenshotEntry))
          .catch((err) => {
            console.warn('Background screenshot hook notice:', err?.message || err);
          });
      }

      return screenshotPath;
    } catch (error) {
      try {
        mainWindow.setOpacity(Number.isFinite(currentOpacity) ? currentOpacity : 1.0);
      } catch (_) {
        // no-op
      }
      console.error('Stealth screenshot error:', error);
      throw error;
    } finally {
      screenshotInProgress = false;
    }
  }

  async function buildImagePartsFromScreenshots({ strict = true, includeIds = null } = {}) {
    const includeIdSet = Array.isArray(includeIds)
      ? new Set(includeIds.filter((id) => typeof id === 'string' && id.trim().length > 0))
      : null;

    const usableEntries = [];

    for (const entry of screenshots) {
      const normalizedEntry = normalizeScreenshotEntry(entry);
      if (!normalizedEntry) continue;

      if (includeIdSet && (!normalizedEntry.id || !includeIdSet.has(normalizedEntry.id))) {
        continue;
      }

      if (fs.existsSync(normalizedEntry.path)) {
        usableEntries.push(normalizedEntry);
        continue;
      }

      console.error(`Screenshot file not found: ${normalizedEntry.path}`);
      if (strict) {
        throw new Error(`Screenshot file not found: ${normalizedEntry.path}`);
      }
    }

    const imageParts = usableEntries.map((entry) => {
      if (nativeImage) {
        try {
          let img = nativeImage.createFromPath(entry.path);
          if (img && !img.isEmpty()) {
            const { width } = img.getSize();
            if (width > MAX_VISION_IMAGE_WIDTH) {
              img = img.resize({ width: MAX_VISION_IMAGE_WIDTH, quality: 'good' });
            }
            const jpegBuffer = img.toJPEG(VISION_JPEG_QUALITY);
            if (jpegBuffer && jpegBuffer.length > 0) {
              return {
                inlineData: {
                  data: jpegBuffer.toString('base64'),
                  mimeType: 'image/jpeg'
                }
              };
            }
          }
        } catch (err) {
          console.warn('Screenshot JPEG optimization fallback to PNG:', err?.message || err);
        }
      }

      const imageData = fs.readFileSync(entry.path);
      return {
        inlineData: {
          data: imageData.toString('base64'),
          mimeType: 'image/png'
        }
      };
    });

    return {
      imageParts,
      entries: usableEntries
    };
  }

  function clearStealth() {
    screenshots.forEach((entry) => {
      cleanupScreenshotFile(entry);
    });

    screenshots = [];
    screenshotSequence = 0;

    console.log('All screenshots and context cleared');
    return { success: true };
  }

  function cleanupTransientResources() {
    screenshots.forEach((entry) => {
      cleanupScreenshotFile(entry);
    });

    try {
      const screenshotsDir = getScreenshotsDir();
      if (fs.existsSync(screenshotsDir)) {
        for (const file of fs.readdirSync(screenshotsDir)) {
          if (file.startsWith('capture-') && file.endsWith('.png')) {
            fs.rmSync(path.join(screenshotsDir, file), { force: true });
          }
        }
      }
    } catch (_) {
      // no-op
    }

    screenshots = [];
    screenshotSequence = 0;
  }

  function getScreenshotsCount() {
    return screenshots.length;
  }

  function hasScreenshots() {
    return screenshots.length > 0;
  }

  return {
    buildImagePartsFromScreenshots,
    cleanupTransientResources,
    clearStealth,
    getScreenshotsCount,
    hasScreenshots,
    takeStealthScreenshot
  };
}

module.exports = {
  createScreenshotManager
};
