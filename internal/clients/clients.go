// Package clients talks to the external diagnostic (ML) and maintenance (ТОиР) services.
// Field names follow section 5 of ТЗ v6 exactly; base URLs come from .env.
package clients

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"time"
)

var (
	ErrNotFound    = errors.New("not found")
	ErrValidation  = errors.New("request rejected by schema")
	ErrUnavailable = errors.New("service unavailable")
)

type Diagnosis struct {
	VehicleID     string   `json:"vehicle_id"`
	SessionID     string   `json:"session_id"`
	Status        string   `json:"status"`
	AnomalyType   *string  `json:"anomaly_type"`
	AnomalyTitle  *string  `json:"anomaly_title"`
	AnomalyScore  *float64 `json:"anomaly_score"`
	Confidence    *float64 `json:"confidence"`
	SignalQuality string   `json:"signal_quality"`
	Description   string   `json:"description"`
	ModelVersion  string   `json:"model_version"`
}

type Reference struct {
	Manual  string `json:"manual"`
	PDFPage int    `json:"pdf_page"`
}

type TicketRequest struct {
	VehicleID   string      `json:"vehicle_id"`
	SessionID   string      `json:"session_id"`
	AnomalyType string      `json:"anomaly_type"`
	Conclusion  string      `json:"conclusion"`
	Urgency     string      `json:"urgency"`
	Operations  []string    `json:"operations"`
	SpareParts  []string    `json:"spare_parts"`
	References  []Reference `json:"references"`
}

type TicketResponse struct {
	TicketID string `json:"ticket_id"`
	Status   string `json:"status"`
}

type Client struct {
	mlURL, toirURL string
	http           *http.Client
}

func New(mlURL, toirURL string, timeout time.Duration) *Client {
	return &Client{mlURL: mlURL, toirURL: toirURL, http: &http.Client{Timeout: timeout}}
}

func (c *Client) post(ctx context.Context, url string, body any, out any, okStatus int) error {
	payload, err := json.Marshal(body)
	if err != nil {
		return err
	}
	var lastErr error
	for attempt := 0; attempt < 2; attempt++ {
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(payload))
		if err != nil {
			return err
		}
		req.Header.Set("Content-Type", "application/json; charset=utf-8")
		resp, err := c.http.Do(req)
		if err != nil {
			lastErr = fmt.Errorf("%w: %v", ErrUnavailable, err)
			continue
		}
		data, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		switch {
		case resp.StatusCode == okStatus:
			return json.Unmarshal(data, out)
		case resp.StatusCode == http.StatusNotFound:
			return fmt.Errorf("%w: %s", ErrNotFound, string(data))
		case resp.StatusCode == 422 || resp.StatusCode == 400 || resp.StatusCode == 418:
			return fmt.Errorf("%w (HTTP %d): %s", ErrValidation, resp.StatusCode, string(data))
		default:
			lastErr = fmt.Errorf("%w (HTTP %d): %s", ErrUnavailable, resp.StatusCode, string(data))
		}
	}
	return lastErr
}

// Diagnose fetches the result of an acoustic check: POST {MOCK_ML_URL}/diagnose.
func (c *Client) Diagnose(ctx context.Context, vehicleID, sessionID string) (Diagnosis, error) {
	var d Diagnosis
	err := c.post(ctx, c.mlURL+"/diagnose", map[string]string{"vehicle_id": vehicleID, "session_id": sessionID}, &d, http.StatusOK)
	return d, err
}

// CreateTicket registers a defect-inspection ticket: POST {MOCK_TOIR_URL}/tickets.
func (c *Client) CreateTicket(ctx context.Context, t TicketRequest) (TicketResponse, error) {
	var r TicketResponse
	err := c.post(ctx, c.toirURL+"/tickets", t, &r, http.StatusCreated)
	return r, err
}

// Health reports whether both services answer GET /health.
func (c *Client) Health(ctx context.Context) map[string]bool {
	out := map[string]bool{}
	for name, url := range map[string]string{"ml": c.mlURL, "toir": c.toirURL} {
		req, _ := http.NewRequestWithContext(ctx, http.MethodGet, url+"/health", nil)
		resp, err := c.http.Do(req)
		out[name] = err == nil && resp.StatusCode == 200
		if err == nil {
			resp.Body.Close()
		}
	}
	return out
}
