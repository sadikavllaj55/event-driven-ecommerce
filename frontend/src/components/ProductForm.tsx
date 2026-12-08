import { useState } from 'react';
import toast from 'react-hot-toast';
import ImageUploader from './ImageUploader';
import ProductFormFields from './ProductFormFields';
import {
  EMPTY_PRODUCT_FORM,
  type ExistingImage,
  type ProductFormValues,
} from './productFormModel';
import { usePublicSettings } from '../hooks/usePublicSettings';
import { getErrorMessage } from '../utils/errors';
import { conditionSchema } from '../api/schemas';
import { GENDERS } from '../constants/product';
import type { CreateProductInput } from '../types';
import { useLocale } from '../localization/LocaleContext';

interface Props {
  initialValues?: ProductFormValues;
  existingImages?: ExistingImage[];
  onRemoveExistingImage?: (image: ExistingImage) => void;
  submitLabel: string;
  submittingLabel: string;
  // The page decides what to do (create or update). Throw on failure.
  onSubmit: (input: CreateProductInput, newImages: File[]) => Promise<void>;
}

export default function ProductForm({
  initialValues = EMPTY_PRODUCT_FORM,
  existingImages = [],
  onRemoveExistingImage,
  submitLabel,
  submittingLabel,
  onSubmit,
}: Props) {
  const [form, setForm] = useState<ProductFormValues>(initialValues);
  const [newImages, setNewImages] = useState<File[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const { maxImages } = usePublicSettings();
  const { t } = useLocale();

  function update(field: keyof ProductFormValues, value: string) {
    setForm((f) => ({ ...f, [field]: value }));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const salePrice = Number(form.price);
    if (
      !form.name.trim() ||
      !form.price.trim() ||
      !Number.isFinite(salePrice) ||
      salePrice < 0
    ) {
      toast.error(t('Name and a valid sale price are required'));
      return;
    }

    const originalPrice = form.original_price.trim()
      ? Number(form.original_price)
      : null;
    if (
      originalPrice !== null &&
      (!Number.isFinite(originalPrice) ||
        Math.round(originalPrice * 100) <= Math.round(salePrice * 100))
    ) {
      toast.error(t('Original price must be higher than the sale price'));
      return;
    }

    const condition = conditionSchema.safeParse(form.condition);
    if (!condition.success) {
      toast.error(t('Choose a condition'));
      return;
    }
    if (!GENDERS.some((department) => department.value === form.gender)) {
      toast.error(t('Choose a department'));
      return;
    }

    setSubmitting(true);
    try {
      await onSubmit(
        {
          name: form.name.trim(),
          description: form.description,
          price: salePrice,
          original_price: originalPrice,
          stock: Math.max(
            1,
            form.stock.trim() ? Number.parseInt(form.stock, 10) : 1,
          ),
          brand: form.brand,
          size: form.size,
          color: form.color,
          material: form.material,
          condition: condition.data,
          gender: form.gender,
          category_id: form.category_id || null,
        },
        newImages,
      );
    } catch (err) {
      toast.error(t(getErrorMessage(err, t('Something went wrong'))));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      <ProductFormFields form={form} onChange={update} />
      <div>
        <label className="mb-1.5 block text-xs font-semibold text-gray-600">
          {t('Photos')}
        </label>
        <ImageUploader
          images={newImages}
          onChange={setNewImages}
          max={maxImages}
          existingUrls={existingImages.map((img) => img.image_url)}
          onRemoveExisting={
            onRemoveExistingImage
              ? (url) => {
                  const img = existingImages.find((i) => i.image_url === url);
                  if (img) onRemoveExistingImage(img);
                }
              : undefined
          }
        />
      </div>

      <button
        type="submit"
        disabled={submitting}
        aria-busy={submitting}
        className="h-12 w-full rounded-lg bg-teal-700 px-5 text-sm font-semibold text-white shadow-sm transition duration-150 hover:bg-teal-800 hover:shadow-md focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-teal-500/20 active:scale-[.99] disabled:cursor-not-allowed disabled:opacity-55 disabled:shadow-none motion-reduce:transition-none"
      >
        {t(submitting ? submittingLabel : submitLabel)}
      </button>
    </form>
  );
}
