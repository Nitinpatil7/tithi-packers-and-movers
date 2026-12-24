const express = require("express");
const multer = require("multer");
const controller = require("../controllers/icon.controller");
const adminAuth = require("../middlewere/adminAuth.middlewere");
const ApiError = require("../utility/apierror");

const router = express.Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter(req, file, callback) {
    if (!["image/png", "image/jpeg", "image/webp", "image/svg+xml"].includes(file.mimetype)) {
      return callback(new ApiError(400, "Icon must be a PNG, JPEG, WebP, or SVG image"));
    }
    return callback(null, true);
  },
});

const handleIconUpload = (req, res, next) => {
  upload.single("icon")(req, res, (error) => {
    if (!error) return next();
    if (error.code === "LIMIT_FILE_SIZE") return next(new ApiError(400, "Icon image must be 5 MB or smaller"));
    return next(error);
  });
};

router.post("/upload", adminAuth, handleIconUpload, controller.uploadIcon);

module.exports = router;
