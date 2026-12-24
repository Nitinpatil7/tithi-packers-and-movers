const path = require("path");
const { randomUUID } = require("crypto");
const { HeadObjectCommand, PutObjectCommand } = require("@aws-sdk/client-s3");
const ApiError = require("../utility/apierror");
const logger = require("../utility/logger");
const { r2Client, bucketName } = require("../config/r2Client");

let sharp;
try {
  sharp = require("sharp");
} catch (error) {
  try {
    sharp = require(path.resolve(__dirname, "../../frontend/node_modules/sharp"));
  } catch (_) {
    sharp = null;
  }
}

const COMPLETION_PROOF_MAX_BYTES = 300 * 1024;
const FEEDBACK_IMAGE_MAX_BYTES = 950 * 1024;
const ICON_MAX_BYTES = 120 * 1024;
const SITE_LOGO_MAX_BYTES = 180 * 1024;

const extensionFor = (file) => {
  const originalExtension = path.extname(file.originalname || "").toLowerCase();
  if (file.mimetype === "image/png") return originalExtension === ".png" ? ".png" : ".png";
  if (file.mimetype === "image/jpeg") return [".jpg", ".jpeg"].includes(originalExtension) ? originalExtension : ".jpg";
  if (file.mimetype === "image/webp") return ".webp";
  if (file.mimetype === "image/svg+xml") return ".svg";
  return "";
};

const compressImageToWebp = async (file, {
  maxBytes,
  startWidth = 1800,
  minWidth = 900,
  startQuality = 82,
  minQuality = 56,
  baseName = "image",
} = {}) => {
  if (!sharp) {
    throw new ApiError(500, "Image compression dependency is not installed");
  }

  let width = startWidth;
  let quality = startQuality;
  let buffer = null;

  for (let attempt = 0; attempt < 8; attempt += 1) {
    buffer = await sharp(file.buffer, { failOn: "none" })
      .rotate()
      .resize({ width, height: width, fit: "inside", withoutEnlargement: true })
      .webp({ quality, effort: 5 })
      .toBuffer();

    if (buffer.length <= maxBytes || (quality <= minQuality && width <= minWidth)) break;
    if (quality > minQuality) quality = Math.max(minQuality, quality - 8);
    else width = Math.max(minWidth, width - 180);
  }

  if (!buffer || buffer.length > maxBytes) {
    throw new ApiError(400, `${baseName} could not be compressed under ${Math.round(maxBytes / 1024)} KB. Please choose a smaller image.`);
  }

  return {
    ...file,
    buffer,
    size: buffer.length,
    mimetype: "image/webp",
    originalname: `${path.basename(file.originalname || baseName, path.extname(file.originalname || ""))}.webp`,
  };
};

const compressCompletionProofImage = async (file) => compressImageToWebp(file, {
  maxBytes: COMPLETION_PROOF_MAX_BYTES,
  startWidth: 1800,
  minWidth: 1200,
  startQuality: 82,
  minQuality: 58,
  baseName: "completion-proof",
});

const compressIconImage = async (file) => {
  if (!file) return file;
  return compressImageToWebp(file, {
    maxBytes: ICON_MAX_BYTES,
    startWidth: 512,
    minWidth: 160,
    startQuality: 82,
    minQuality: 58,
    baseName: "icon",
  });
};

const compressSiteLogoImage = async (file) => {
  if (!file) return file;
  if (!shouldCompressRasterImage(file)) return file;
  return compressImageToWebp(file, {
    maxBytes: SITE_LOGO_MAX_BYTES,
    startWidth: 1200,
    minWidth: 360,
    startQuality: 82,
    minQuality: 58,
    baseName: "site-logo",
  });
};

const fileFromDataUrl = (dataUrl, baseName = "feedback") => {
  const match = String(dataUrl || "").match(/^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/=]+)$/i);
  if (!match) throw new ApiError(400, "Image must be a valid image upload");
  const subtype = match[1].toLowerCase().replace("jpg", "jpeg");
  const buffer = Buffer.from(match[2], "base64");
  if (!buffer.length) throw new ApiError(400, "Image upload is empty");
  return {
    buffer,
    size: buffer.length,
    mimetype: `image/${subtype}`,
    originalname: `${baseName}.${subtype === "jpeg" ? "jpg" : subtype}`,
  };
};

const uploadImage = async (file, { folder = "icons", missingMessage = "Please select an icon image to upload", errorLabel = "Icon" } = {}) => {
  if (!file) throw new ApiError(400, missingMessage);

  const cdnBase = String(process.env.NEXT_PUBLIC_ICON_CDN || "").trim().replace(/\/$/, "");
  if (!cdnBase) throw new ApiError(500, `${errorLabel} CDN URL is not configured`);

  const extension = extensionFor(file).replace(".", "");
  const key = folder === "icons"
    ? `${folder}/${randomUUID()}.${extension}`
    : `${folder}/${randomUUID()}-${extension}`;
  const imageUrl = `${cdnBase}/${key}`;

  try {
    await r2Client.send(new PutObjectCommand({
      Bucket: bucketName,
      Key: key,
      Body: file.buffer,
      ContentType: file.mimetype,
    }));
  } catch (error) {
    logger.error(`R2 ${errorLabel.toLowerCase()} upload failed`, {
      error: error.message,
      stack: error.stack,
      bucketName,
      contentType: file.mimetype,
      size: file.size,
    });
    throw new ApiError(500, `${errorLabel} upload failed. Please try again.`);
  }

  if (folder === "icons") {
    try {
      await r2Client.send(new HeadObjectCommand({ Bucket: bucketName, Key: key }));
      const response = await fetch(imageUrl, {
        method: "HEAD",
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) throw new Error(`Public URL returned HTTP ${response.status}`);
      if (!String(response.headers.get("content-type") || "").toLowerCase().startsWith("image/")) {
        throw new Error("Public URL did not return an image content type");
      }
    } catch (error) {
      logger.error(`R2 ${errorLabel.toLowerCase()} upload verification failed`, {
        bucketName,
        url: imageUrl,
        error: error.message,
      });
      throw new ApiError(502, `${errorLabel} uploaded, but the public image URL could not be verified. Check the R2 bucket and public URL settings.`);
    }
  }

  return { imageUrl, icon: imageUrl };
};

const uploadIcon = async (file) => {
  const compressed = await compressIconImage(file);
  const result = await uploadImage(compressed, { folder: "icons", errorLabel: "Icon" });
  return { icon: result.icon };
};

const uploadSiteLogo = async (file) => {
  const compressed = await compressSiteLogoImage(file);
  const result = await uploadImage(compressed, {
    folder: "site-logos",
    missingMessage: "Please select a logo image to upload",
    errorLabel: "Logo",
  });
  return { logoUrl: result.imageUrl };
};

const uploadCompletionProof = async (file) => {
  const compressed = await compressCompletionProofImage(file);
  return uploadImage(compressed, {
    folder: "completion-proofs",
    missingMessage: "Please select a completion proof image to upload",
    errorLabel: "Completion proof",
  });
};

const uploadFeedbackImage = async (dataUrl) => {
  const file = fileFromDataUrl(dataUrl, "feedback");
  const compressed = await compressImageToWebp(file, {
    maxBytes: FEEDBACK_IMAGE_MAX_BYTES,
    startWidth: 1400,
    minWidth: 720,
    startQuality: 82,
    minQuality: 56,
    baseName: "feedback",
  });
  return uploadImage(compressed, {
    folder: "feedback",
    missingMessage: "Please select a feedback image to upload",
    errorLabel: "Feedback image",
  });
};

module.exports = { uploadIcon, uploadSiteLogo, uploadCompletionProof, uploadFeedbackImage, compressImageToWebp };
