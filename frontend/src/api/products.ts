import { api } from './client';
import type {
  PagedProducts,
  Product,
  PagedProductSearch,
  CreateProductInput,
} from '../types';
import {
  pagedProductsSchema,
  productSchema,
  pagedProductSearchSchema,
} from './schemas';

export interface ProductSearchOptions {
  minPrice?: number;
  maxPrice?: number;
  condition?: string;
  page?: number;
  limit?: number;
  sort?: 'newest' | 'cheapest' | 'most_expensive';
}

export const productApi = {
  // Browse (paginated)
  list: async (page: number, limit: number): Promise<PagedProducts> => {
    const res = await api.get<PagedProducts>('/products', {
      params: { page, limit },
    });
    return pagedProductsSchema.parse(res.data);
  },

  // Search (Elasticsearch)
  search: async (
    query: string,
    category?: string,
    gender?: string,
    options: ProductSearchOptions = {},
  ): Promise<PagedProductSearch> => {
    const res = await api.get<unknown>('/products/search', {
      params: {
        q: query,
        category,
        gender,
        min_price: options.minPrice,
        max_price: options.maxPrice,
        condition: options.condition,
        page: options.page,
        limit: options.limit,
        sort: options.sort,
      },
    });
    return pagedProductSearchSchema.parse(res.data);
  },

  // Single product
  getById: async (id: string): Promise<Product> => {
    const res = await api.get<Product>(`/products/${id}`);
    return productSchema.parse(res.data);
  },

  // Seller's own listings
  listMine: async (page: number, limit: number): Promise<PagedProducts> => {
    const res = await api.get<PagedProducts>('/products/mine', {
      params: { page, limit },
    });
    return pagedProductsSchema.parse(res.data);
  },

  // Create a listing
  create: async (input: CreateProductInput): Promise<Product> => {
    const res = await api.post<Product>('/products', input);
    return productSchema.parse(res.data);
  },
  // Update a listing (send ALL fields — the backend overwrites every column)
  update: async (id: string, input: CreateProductInput): Promise<Product> => {
    const res = await api.put<Product>(`/products/${id}`, input);
    return productSchema.parse(res.data);
  },

  // Delete one image from a listing
  deleteImage: async (productId: string, imageId: string): Promise<void> => {
    await api.delete(`/products/${productId}/images/${imageId}`);
  },

  // Change status (active/inactive)
  setStatus: async (id: string, status: string): Promise<void> => {
    await api.patch(`/products/${id}/status`, { status });
  },

  // Soft delete
  remove: async (id: string): Promise<void> => {
    await api.delete(`/products/${id}`);
  },

  // Upload an image to a product
  uploadImage: async (productId: string, file: File): Promise<void> => {
    const fd = new FormData();
    fd.append('image', file);
    await api.post(`/products/${productId}/images`, fd, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
  },
};
