import { useEffect, useRef, useState } from 'react';
import { useLocale } from '../localization/LocaleContext';

interface Props {
  images: File[];
  onChange: (images: File[]) => void;
  max?: number;
  label?: string;
  existingUrls?: string[];
  onRemoveExisting?: (url: string) => void;
}

export default function ImageUploader({
  images,
  onChange,
  max = 5,
  existingUrls = [],
  onRemoveExisting,
}: Props) {
  const { t } = useLocale();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const totalCount = images.length + existingUrls.length;
  const canAddMore = totalCount < max;

  function addFiles(files: File[]) {
    const imageFiles = files.filter((f) => f.type.startsWith('image/'));
    const available = max - totalCount;
    onChange([...images, ...imageFiles.slice(0, available)]);
  }

  function handleSelect(e: React.ChangeEvent<HTMLInputElement>) {
    addFiles(Array.from(e.target.files ?? []));
    if (inputRef.current) inputRef.current.value = '';
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragging(false);
    addFiles(Array.from(e.dataTransfer.files));
  }

  function remove(index: number) {
    onChange(images.filter((_, i) => i !== index));
  }

  return (
    <div>
      {/* Drop zone */}
      {canAddMore && (
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
          className={`w-full cursor-pointer rounded-xl border-2 border-dashed bg-white p-6 text-center transition duration-150 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-teal-500/15 motion-reduce:transition-none ${
            dragging
              ? 'border-teal-500 bg-teal-50'
              : 'border-gray-300 hover:border-teal-400 hover:bg-gray-50'
          }`}
        >
          <div className="text-3xl mb-2">📷</div>
          <p className="text-sm font-medium text-gray-700">
            {t('Drag & drop photos, or')} <span className="text-teal-600">{t('browse')}</span>
          </p>
          <p className="text-xs text-gray-400 mt-1">
            {max > 1 ? t('Up to {max} images', { max }) : t('Single image')} · {t('{count} of {max} added', { count: totalCount, max })}
          </p>
        </button>
      )}

      {/* Previews */}
      {(images.length > 0 || existingUrls.length > 0) && (
        <div className="flex flex-wrap gap-3 mt-3">
          {existingUrls.map((url) => (
            <div
              key={url}
              className="relative w-24 h-24 rounded-lg overflow-hidden border group"
            >
              <img src={url} alt="" className="w-full h-full object-cover" />
              {onRemoveExisting && (
                <button
                  type="button"
                  onClick={() => onRemoveExisting(url)}
                  aria-label={t('Remove existing photo')}
                  className="absolute right-1 top-1 flex h-7 w-7 items-center justify-center rounded-full bg-black/70 text-xs text-white opacity-100 transition-opacity hover:bg-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white sm:opacity-0 sm:group-hover:opacity-100 motion-reduce:transition-none"
                >
                  ✕
                </button>
              )}
            </div>
          ))}

          {images.map((file, i) => (
            <div
              key={i}
              className="relative w-24 h-24 rounded-lg overflow-hidden border group"
            >
              <ImagePreview file={file} position={i + 1} />
              <button
                type="button"
                onClick={() => remove(i)}
                aria-label={t('Remove photo {position}', { position: i + 1 })}
                className="absolute right-1 top-1 flex h-7 w-7 items-center justify-center rounded-full bg-black/70 text-xs text-white opacity-100 transition-opacity hover:bg-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white sm:opacity-0 sm:group-hover:opacity-100 motion-reduce:transition-none"
              >
                ✕
              </button>
              {i === 0 && (
                <span className="absolute bottom-1 left-1 bg-teal-600 text-white text-[10px] px-1.5 py-0.5 rounded">
                  {t('Cover')}
                </span>
              )}
            </div>
          ))}
        </div>
      )}

      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        multiple={max > 1}
        onChange={handleSelect}
        className="hidden"
      />
    </div>
  );
}

function ImagePreview({ file, position }: { file: File; position: number }) {
  const { t } = useLocale();
  const imageRef = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const preview = URL.createObjectURL(file);
    const image = imageRef.current;
    if (image) image.src = preview;
    return () => {
      image?.removeAttribute('src');
      URL.revokeObjectURL(preview);
    };
  }, [file]);
  return (
    <img
      ref={imageRef}
      alt={t('Preview {position}', { position })}
      className="w-full h-full object-cover"
    />
  );
}
