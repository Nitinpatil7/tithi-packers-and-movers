'use client';

import { useEffect, useState } from 'react';
import { ImageIcon } from 'lucide-react';
import toast from 'react-hot-toast';

const MAX_ICON_FILE_BYTES = 5 * 1024 * 1024;
const ALLOWED_ICON_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'];

export function IconPreview({ icon, className = 'h-12 w-12' }) {
  const [failedIcon, setFailedIcon] = useState('');
  if (icon && failedIcon === icon) return <span className={`${className} grid place-items-center rounded-lg bg-sky-50 text-slate-400`}><ImageIcon className="h-5 w-5" /></span>;
  return icon ? (
    <img
      src={icon}
      onError={() => setFailedIcon(icon)}
      alt=""
      width={64}
      height={64}
      className={`${className} rounded-lg object-cover dark:drop-shadow-[0_10px_18px_rgba(0,0,0,0.32)]`}
    />
  ) : (
    <span className={className} />
  );
}

export default function IconInput({ value, onChange, uploadIcon, onValidityChange, label = 'Icon image' }) {
  const [uploadError, setUploadError] = useState('');
  const [editingUrl, setEditingUrl] = useState(!value);
  const [validation, setValidation] = useState('');

  useEffect(() => {
    const url = String(value || '').trim();
    if (!url) {
      setValidation('');
      onValidityChange?.(true);
      return;
    }
    onValidityChange?.(false);
    if (!/^(https?:\/\/|\/(?!\/))/i.test(url)) {
      setValidation('Enter a valid image URL starting with https:// or upload a file.');
      return;
    }
    setValidation('Checking image...');
    let image;
    const timer = window.setTimeout(() => {
      image = new window.Image();
      image.onload = () => { window.clearTimeout(timeout); setValidation(''); onValidityChange?.(true); };
      image.onerror = () => {
        window.clearTimeout(timeout);
        const isR2IconUrl = /^https:\/\/[^/]+\.r2\.dev\/icons\//i.test(url);
        setValidation(isR2IconUrl
          ? 'R2 could not serve this icon URL. Check that the object exists and is public, or upload the image file again.'
          : 'Image could not load. Use a direct public image URL or upload a file.');
      };
      image.src = url;
    }, 300);
    const timeout = window.setTimeout(() => {
      if (image) { image.onload = null; image.onerror = null; }
      setValidation('Image loading timed out. Check the URL or upload a file.');
    }, 8300);
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(timeout);
      if (image) { image.onload = null; image.onerror = null; }
    };
  }, [value, onValidityChange]);

  const uploadFile = async (file) => {
    setUploadError('');
    if (!file) return;
    if (!ALLOWED_ICON_TYPES.includes(file.type)) {
      setUploadError('Icon must be a PNG, JPEG, WebP, or SVG image.');
      return;
    }
    if (file.size > MAX_ICON_FILE_BYTES) {
      setUploadError('Icon image must be 5 MB or smaller.');
      return;
    }
    try {
      const uploaded = await uploadIcon.mutateAsync(file);
      if (!uploaded.icon) throw new Error('Upload did not return an image URL.');
      onChange(uploaded.icon);
      setEditingUrl(false);
      toast.success('Icon uploaded');
    } catch (error) {
      setUploadError(error.message || 'Icon upload failed. Please try again.');
    }
  };

  const chooseFile = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    await uploadFile(file);
  };

  const pasteIcon = async (event) => {
    const items = Array.from(event.clipboardData?.items || []);
    const imageItem = items.find((item) => item.kind === 'file' && ALLOWED_ICON_TYPES.includes(item.type));
    const imageFile = imageItem?.getAsFile();
    if (imageFile) {
      event.preventDefault();
      await uploadFile(imageFile);
      return;
    }

    const text = event.clipboardData?.getData('text/plain')?.trim();
    if (text && /^https?:\/\//i.test(text)) {
      event.preventDefault();
      setUploadError('');
      onChange(text);
      setEditingUrl(false);
    }
  };

  return (
    <label className="block">
      <span className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-500">{label}</span>
      <div onPaste={pasteIcon} tabIndex={0} className="rounded-lg bg-sky-50/30 p-3 outline-none transition focus:ring-2 focus:ring-sky-200 dark:bg-white/5 dark:shadow-[0_14px_28px_rgba(0,0,0,0.18)]">
        {value && !editingUrl ? (
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <IconPreview icon={value} className="h-14 w-14" />
              <span className="text-xs font-bold text-slate-500 dark:text-slate-300">Icon selected</span>
            </div>
            <div className="flex shrink-0 gap-2">
              <button type="button" onClick={() => setEditingUrl(true)} className="rounded-lg bg-white px-3 py-2 text-xs font-bold text-sky-700 shadow-sm dark:bg-slate-900 dark:text-sky-200">Edit URL</button>
              <button type="button" onClick={() => { setUploadError(''); onChange(''); setEditingUrl(true); }} className="rounded-lg bg-white px-3 py-2 text-xs font-bold text-red-500 shadow-sm dark:bg-slate-900">Remove</button>
            </div>
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
            <div className="relative">
              <ImageIcon className="absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input value={value || ''} onChange={(event) => { setUploadError(''); onChange(event.target.value); }} className="admin-field bg-white pl-12" placeholder="Paste image URL here, or paste an image" />
              {value && <IconPreview icon={value} className="mt-3 h-14 w-14" />}
            </div>
            <label className={`inline-flex cursor-pointer items-center justify-center gap-2 rounded-lg bg-white px-4 py-3 text-sm font-bold text-sky-700 shadow-sm hover:bg-sky-50 dark:bg-slate-900 dark:text-sky-200 ${uploadIcon.isPending ? 'pointer-events-none opacity-60' : ''}`}>
              <ImageIcon className="h-4 w-4" />
              {uploadIcon.isPending ? 'Uploading...' : 'Choose file'}
              <input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" onChange={chooseFile} className="sr-only" disabled={uploadIcon.isPending} />
            </label>
          </div>
        )}
        {uploadIcon.isPending && <p className="mt-2 text-xs font-bold text-sky-600">Uploading icon...</p>}
        {validation && <p className="mt-2 text-xs font-bold text-slate-600" role="status">{validation}</p>}
        {uploadError && <p className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-xs font-bold text-red-600">{uploadError}</p>}
      </div>
    </label>
  );
}
