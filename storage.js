// storage.js — Firebase Storage Uploads with Progress & Image Compression
import { storage, ref, uploadBytesResumable, getDownloadURL } from "./firebase.js";

/**
 * Compresses large images client-side before uploading to Firebase Storage
 */
async function compressImageIfNeeded(file) {
  if (!file.type.startsWith("image/") || file.type === "image/gif") return file;

  return new Promise((resolve) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      const maxDim = 1280;
      let { width, height } = img;
      if (width <= maxDim && height <= maxDim) return resolve(file);

      if (width > height) {
        height = Math.round((height * maxDim) / width);
        width = maxDim;
      } else {
        width = Math.round((width * maxDim) / height);
        height = maxDim;
      }

      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      canvas.getContext("2d").drawImage(img, 0, 0, width, height);
      canvas.toBlob(
        (blob) => resolve(blob ? new File([blob], file.name, { type: "image/jpeg" }) : file),
        "image/jpeg",
        0.82
      );
    };
    img.onerror = () => resolve(file);
    img.src = url;
  });
}

/**
 * Uploads any media/attachment to Firebase Storage and returns { url, type, name }
 */
export async function uploadMediaFile(file, folderPath, onProgress = null) {
  if (!file) throw new Error("No file selected");
  const maxBytes = 25 * 1024 * 1024; // 25MB limit
  if (file.size > maxBytes) throw new Error("File exceeds 25MB limit");

  const processedFile = await compressImageIfNeeded(file);
  const safeName = `${Date.now()}_${file.name.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
  const storageRef = ref(storage, `${folderPath}/${safeName}`);

  return new Promise((resolve, reject) => {
    const task = uploadBytesResumable(storageRef, processedFile);
    task.on(
      "state_changed",
      (snap) => {
        if (onProgress && snap.totalBytes > 0) {
          onProgress(Math.round((snap.bytesTransferred / snap.totalBytes) * 100));
        }
      },
      (error) => reject(error),
      async () => {
        const url = await getDownloadURL(task.snapshot.ref);
        let mediaType = "file";
        if (file.type.startsWith("image/")) mediaType = "image";
        else if (file.type.startsWith("video/")) mediaType = "video";

        resolve({ url, type: mediaType, name: file.name });
      }
    );
  });
}
