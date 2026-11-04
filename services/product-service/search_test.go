package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
	"time"

	"product-service/internal/domain"
	"product-service/internal/repository"
	"product-service/internal/service"
)

func TestCatalogueSearchFields(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		writer.Header().Set("X-Elastic-Product", "Elasticsearch")
		writer.Header().Set("Content-Type", "application/json")
		if request.URL.Path == "/" {
			json.NewEncoder(writer).Encode(map[string]any{"version": map[string]string{"number": "8.13.0"}})
			return
		}
		if request.URL.Path != "/products/_search" {
			t.Errorf("unexpected request: %s %s", request.Method, request.URL)
		}
		var body struct {
			From  int              `json:"from"`
			Size  int              `json:"size"`
			Sort  []map[string]any `json:"sort"`
			Query struct {
				Bool struct {
					Must []struct {
						Bool struct {
							Should []struct {
								MultiMatch struct {
									Fields []string `json:"fields"`
								} `json:"multi_match"`
							} `json:"should"`
						} `json:"bool"`
					} `json:"must"`
				} `json:"bool"`
			} `json:"query"`
		}
		if err := json.NewDecoder(request.Body).Decode(&body); err != nil {
			t.Error(err)
			return
		}
		if len(body.Query.Bool.Must) != 1 || len(body.Query.Bool.Must[0].Bool.Should) != 2 {
			t.Errorf("expected fuzzy and prefix queries: %+v", body)
			return
		}
		if body.From != 0 || body.Size != 12 || len(body.Sort) != 2 {
			t.Errorf("search pagination/sort = from %d, size %d, sort %v", body.From, body.Size, body.Sort)
		}
		for _, clause := range body.Query.Bool.Must[0].Bool.Should {
			want := []string{"name^2", "brand^2", "category_names", "description", "seller_name"}
			if !reflect.DeepEqual(clause.MultiMatch.Fields, want) {
				t.Errorf("search fields = %v, want %v", clause.MultiMatch.Fields, want)
			}
		}
		json.NewEncoder(writer).Encode(map[string]any{"hits": map[string]any{
			"total": map[string]any{"value": 0},
			"hits":  []any{},
		}})
	}))
	defer server.Close()
	search, err := NewSearch([]string{server.URL}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := search.SearchProducts(service.SearchFilters{Query: "Nike"}); err != nil {
		t.Fatal(err)
	}
}

func TestCatalogueSearchFiltersAndPagination(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		writer.Header().Set("X-Elastic-Product", "Elasticsearch")
		writer.Header().Set("Content-Type", "application/json")
		if request.URL.Path == "/" {
			json.NewEncoder(writer).Encode(map[string]any{"version": map[string]string{"number": "8.13.0"}})
			return
		}
		var body map[string]any
		if err := json.NewDecoder(request.Body).Decode(&body); err != nil {
			t.Error(err)
			return
		}
		if body["from"] != float64(12) || body["size"] != float64(6) {
			t.Errorf("pagination = from %v, size %v", body["from"], body["size"])
		}
		sortFields, ok := body["sort"].([]any)
		if !ok || len(sortFields) != 2 {
			t.Fatalf("sort fields = %v", body["sort"])
		}
		priceSort, ok := sortFields[0].(map[string]any)["price_cents"].(map[string]any)
		if !ok || priceSort["order"] != "desc" {
			t.Errorf("price sorting = %v", sortFields[0])
		}
		boolQuery := body["query"].(map[string]any)["bool"].(map[string]any)
		filter := boolQuery["filter"].([]any)
		if len(filter) != 2 {
			t.Fatalf("filters = %v", filter)
		}
		conditionTerm := filter[0].(map[string]any)["term"].(map[string]any)
		if conditionTerm["condition.keyword"] != "very_good" {
			t.Errorf("condition filter = %v", conditionTerm)
		}
		priceRange := filter[1].(map[string]any)["range"].(map[string]any)["price_cents"].(map[string]any)
		if priceRange["gte"] != float64(1000) || priceRange["lte"] != float64(5000) {
			t.Errorf("price range = %v", priceRange)
		}
		json.NewEncoder(writer).Encode(map[string]any{"hits": map[string]any{
			"total": map[string]any{"value": 20},
			"hits": []any{
				map[string]any{"_source": map[string]any{"id": "product-1"}},
			},
		}})
	}))
	defer server.Close()
	search, err := NewSearch([]string{server.URL}, nil)
	if err != nil {
		t.Fatal(err)
	}
	results, err := search.SearchProducts(service.SearchFilters{
		Condition: "very_good",
		MinPrice:  1000,
		MaxPrice:  5000,
		Page:      3,
		Limit:     6,
		Sort:      "most_expensive",
	})
	if err != nil {
		t.Fatal(err)
	}
	if results.Total != 20 || results.Page != 3 || results.Limit != 6 || len(results.Products) != 1 {
		t.Errorf("search results = %+v", results)
	}
}

type catalogueCategories struct {
	repository.CategoryRepository
	byID map[string]domain.Category
}

func (categories *catalogueCategories) GetCategory(ctx context.Context, id string) (*domain.Category, error) {
	category, found := categories.byID[id]
	if !found {
		return nil, domain.ErrCategoryNotFound
	}
	return &category, nil
}

func TestCatalogueIndexCategoryNames(t *testing.T) {
	rootID, parentID, leafID := "clothing", "shoes", "trainers"
	missingID, cycleID := "missing", "cycle"
	categories := &catalogueCategories{byID: map[string]domain.Category{
		rootID:   {ID: rootID, Name: "Clothing"},
		parentID: {ID: parentID, Name: "Shoes", ParentID: &rootID},
		leafID:   {ID: leafID, Name: "Trainers", ParentID: &parentID},
		cycleID:  {ID: cycleID, Name: "Cycle", ParentID: &cycleID},
	}}
	for _, testCase := range []struct {
		name       string
		categoryID *string
		want       []string
		wantError  bool
	}{
		{name: "subcategory and ancestors", categoryID: &leafID, want: []string{"Trainers", "Shoes", "Clothing"}},
		{name: "root category", categoryID: &rootID, want: []string{"Clothing"}},
		{name: "uncategorized", want: []string{}},
		{name: "missing category", categoryID: &missingID, wantError: true},
		{name: "category cycle", categoryID: &cycleID, wantError: true},
	} {
		t.Run(testCase.name, func(t *testing.T) {
			indexed := false
			server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
				writer.Header().Set("X-Elastic-Product", "Elasticsearch")
				writer.Header().Set("Content-Type", "application/json")
				if request.URL.Path == "/" {
					json.NewEncoder(writer).Encode(map[string]any{"version": map[string]string{"number": "8.13.0"}})
					return
				}
				indexed = true
				var document struct {
					Brand         string    `json:"brand"`
					CategoryNames []string  `json:"category_names"`
					CreatedAt     time.Time `json:"created_at"`
				}
				if err := json.NewDecoder(request.Body).Decode(&document); err != nil {
					t.Error(err)
				}
				createdAt := time.Date(2026, 10, 30, 12, 0, 0, 0, time.UTC)
				if document.Brand != "Nike" || !reflect.DeepEqual(document.CategoryNames, testCase.want) || !document.CreatedAt.Equal(createdAt) {
					t.Errorf("indexed document = %+v, want brand Nike and categories %v", document, testCase.want)
				}
				json.NewEncoder(writer).Encode(map[string]string{"result": "created"})
			}))
			defer server.Close()
			search, err := NewSearch([]string{server.URL}, categories)
			if err != nil {
				t.Fatal(err)
			}
			err = search.IndexProduct(domain.Product{ID: "product-1", Brand: "Nike", CategoryID: testCase.categoryID, CreatedAt: time.Date(2026, 10, 30, 12, 0, 0, 0, time.UTC)})
			if (err != nil) != testCase.wantError || indexed == testCase.wantError {
				t.Fatalf("indexing error=%v, indexed=%v, wantError=%v", err, indexed, testCase.wantError)
			}
		})
	}
}
