package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log"
	"strings"
	"time"

	"github.com/elastic/go-elasticsearch/v8"

	"product-service/internal/domain"
	"product-service/internal/repository"
	"product-service/internal/service"
)

const indexName = "products"

// Search wraps the Elasticsearch client
type Search struct {
	client     *elasticsearch.Client
	categories repository.CategoryRepository
}

// NewSearch connects to Elasticsearch and ensures the index exists
func NewSearch(addresses []string, categories repository.CategoryRepository) (*Search, error) {
	client, err := elasticsearch.NewClient(elasticsearch.Config{
		Addresses: addresses,
	})
	if err != nil {
		return nil, err
	}

	// Verify connection
	res, err := client.Info()
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()

	log.Println("Connected to Elasticsearch")
	return &Search{client: client, categories: categories}, nil
}

// IndexProduct adds/updates a product in the search index
func (s *Search) IndexProduct(p domain.Product) error {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	categoryID := ""
	categoryNames := []string{}
	if p.CategoryID != nil {
		categoryID = *p.CategoryID
		current := p.CategoryID
		visited := make(map[string]bool)
		for current != nil {
			if visited[*current] {
				return fmt.Errorf("category cycle while indexing product %s", p.ID)
			}
			visited[*current] = true
			category, err := s.categories.GetCategory(ctx, *current)
			if err != nil {
				return fmt.Errorf("load category for product %s: %w", p.ID, err)
			}
			categoryNames = append(categoryNames, category.Name)
			current = category.ParentID
		}
	}
	coverImage := ""
	if len(p.Images) > 0 {
		coverImage = p.Images[0].ImageURL
	}
	doc := map[string]any{
		"id":                   p.ID,
		"seller_id":            p.SellerID,
		"seller_name":          p.SellerName,
		"name":                 p.Name,
		"description":          p.Description,
		"price_cents":          p.PriceCents,
		"original_price_cents": p.OriginalPriceCents,
		"stock":                p.Stock,
		"gender":               p.Gender,
		"brand":                p.Brand,
		"condition":            p.Condition,
		"color":                p.Color,
		"material":             p.Material,
		"category_id":          categoryID,
		"category_names":       categoryNames,
		"image_url":            coverImage,
		"created_at":           p.CreatedAt,
	}

	body, err := json.Marshal(doc)
	if err != nil {
		return err
	}

	res, err := s.client.Index(
		indexName,
		bytes.NewReader(body),
		s.client.Index.WithDocumentID(p.ID),
		s.client.Index.WithContext(ctx),
	)
	if err != nil {
		return err
	}
	defer res.Body.Close()

	if res.IsError() {
		return fmt.Errorf("failed to index product: %s", res.String())
	}
	return nil
}

// DeleteProduct removes a product from the search index
func (s *Search) DeleteProduct(productID string) error {
	res, err := s.client.Delete(indexName, productID,
		s.client.Delete.WithContext(context.Background()))
	if err != nil {
		return err
	}
	defer res.Body.Close()
	return nil
}

// SearchProducts runs a full-text search with optional filters
func (s *Search) SearchProducts(f service.SearchFilters) (*service.SearchResults, error) {
	page, limit, offset := normalizeSearchPage(f.Page, f.Limit)
	sort := f.Sort
	if sort == "" {
		sort = "newest"
	}
	fields := []string{"name^2", "brand^2", "category_names", "description", "seller_name"}
	// Build the "must" clause (full-text search)
	must := []map[string]any{}
	if strings.TrimSpace(f.Query) != "" {
		must = append(must, map[string]any{
			"bool": map[string]any{
				"should": []map[string]any{
					// Fuzzy full-word match (typo tolerance)
					{
						"multi_match": map[string]any{
							"query":     f.Query,
							"fields":    fields,
							"fuzziness": "AUTO",
						},
					},
					// Prefix match (partial typing: "Backe" → "Backend")
					{
						"multi_match": map[string]any{
							"query":  f.Query,
							"fields": fields,
							"type":   "phrase_prefix",
						},
					},
				},
				"minimum_should_match": 1,
			},
		})
	} else {
		must = append(must, map[string]any{"match_all": map[string]any{}})
	}

	// Build the "filter" clause (exact-match filters — don't affect relevance score)
	filter := []map[string]any{}
	if f.CategoryID != "" {
		filter = append(filter, termFilter("category_id", f.CategoryID))
	}
	if f.Brand != "" {
		filter = append(filter, termFilter("brand", f.Brand))
	}
	if f.Condition != "" {
		filter = append(filter, termFilter("condition", f.Condition))
	}
	if f.Gender != "" {
		filter = append(filter, termFilter("gender", f.Gender))
	}
	// Price range
	if f.MinPrice > 0 || f.MaxPrice > 0 {
		priceRange := map[string]any{}
		if f.MinPrice > 0 {
			priceRange["gte"] = f.MinPrice
		}
		if f.MaxPrice > 0 {
			priceRange["lte"] = f.MaxPrice
		}
		filter = append(filter, map[string]any{
			"range": map[string]any{"price_cents": priceRange},
		})
	}

	// Combine into a bool query
	sortFields := []map[string]any{}
	switch sort {
	case "cheapest":
		sortFields = append(sortFields, map[string]any{"price_cents": map[string]string{"order": "asc"}})
	case "most_expensive":
		sortFields = append(sortFields, map[string]any{"price_cents": map[string]string{"order": "desc"}})
	default:
		sortFields = append(sortFields, map[string]any{"created_at": map[string]string{"order": "desc", "missing": "_last"}})
	}
	sortFields = append(sortFields, map[string]any{"id.keyword": map[string]string{"order": "desc"}})

	esQuery := map[string]any{
		"query": map[string]any{
			"bool": map[string]any{
				"must":   must,
				"filter": filter,
			},
		},
		"from": offset,
		"size": limit,
		"sort": sortFields,
	}

	body, err := json.Marshal(esQuery)
	if err != nil {
		return nil, err
	}

	res, err := s.client.Search(
		s.client.Search.WithContext(context.Background()),
		s.client.Search.WithIndex(indexName),
		s.client.Search.WithBody(bytes.NewReader(body)),
	)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()

	if res.IsError() {
		return nil, fmt.Errorf("search error: %s", res.String())
	}

	var result struct {
		Hits struct {
			Total struct {
				Value int `json:"value"`
			} `json:"total"`
			Hits []struct {
				Source map[string]any `json:"_source"`
			} `json:"hits"`
		} `json:"hits"`
	}
	if err := json.NewDecoder(res.Body).Decode(&result); err != nil {
		return nil, err
	}

	products := make([]map[string]any, 0, len(result.Hits.Hits))
	for _, hit := range result.Hits.Hits {
		products = append(products, hit.Source)
	}
	return &service.SearchResults{
		Products: products,
		Total:    result.Hits.Total.Value,
		Page:     page,
		Limit:    limit,
	}, nil
}

func normalizeSearchPage(page, limit int) (int, int, int) {
	if page < 1 {
		page = 1
	}
	if limit < 1 {
		limit = 12
	}
	if limit > 100 {
		limit = 100
	}
	return page, limit, (page - 1) * limit
}

// termFilter builds an exact-match filter (uses .keyword for text fields)
func termFilter(field, value string) map[string]any {
	// For text fields, Elasticsearch auto-creates a .keyword sub-field for exact match
	return map[string]any{
		"term": map[string]any{field + ".keyword": value},
	}
}
