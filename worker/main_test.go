package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/pem"
	"io"
	"log"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"paperwasp/worker/internal/config"
)

type authority struct {
	certificate *x509.Certificate
	key         *ecdsa.PrivateKey
}

// issue writes a certificate and key signed by the authority, or by itself without one.
func issue(t *testing.T, by *authority, name string) (authority, string, string) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	template := &x509.Certificate{
		SerialNumber: big.NewInt(time.Now().UnixNano()), NotAfter: time.Now().Add(time.Hour),
		IPAddresses: []net.IP{net.IPv4(127, 0, 0, 1)}, IsCA: by == nil, BasicConstraintsValid: true,
		KeyUsage: x509.KeyUsageDigitalSignature | x509.KeyUsageCertSign,
	}
	issuer := authority{template, key}
	if by != nil {
		issuer = *by
	}
	der, err := x509.CreateCertificate(rand.Reader, template, issuer.certificate, &key.PublicKey, issuer.key)
	if err != nil {
		t.Fatal(err)
	}
	certificate, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatal(err)
	}
	keyDER, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	certFile, keyFile := filepath.Join(t.TempDir(), name+".pem"), filepath.Join(t.TempDir(), name+".key")
	for path, block := range map[string]*pem.Block{certFile: {Type: "CERTIFICATE", Bytes: der}, keyFile: {Type: "PRIVATE KEY", Bytes: keyDER}} {
		if err := os.WriteFile(path, pem.EncodeToMemory(block), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return authority{certificate, key}, certFile, keyFile
}

func TestGatewayClientProvesWhoItIs(t *testing.T) {
	root, rootFile, _ := issue(t, nil, "ca")
	_, serverCert, serverKey := issue(t, &root, "server")
	_, workerCert, workerKey := issue(t, &root, "worker")

	pool := x509.NewCertPool()
	pool.AddCert(root.certificate)
	pair, err := tls.LoadX509KeyPair(serverCert, serverKey)
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, request *http.Request) {
		if request.URL.Path == "/moved" {
			http.Redirect(w, request, "/", http.StatusFound)
		}
	}))
	server.TLS = &tls.Config{Certificates: []tls.Certificate{pair}, ClientCAs: pool, ClientAuth: tls.RequireAndVerifyClientCert}
	server.Config.ErrorLog = log.New(io.Discard, "", 0)
	server.StartTLS()
	defer server.Close()

	trust, err := loadTLS(config.Config{TLSCertFile: workerCert, TLSKeyFile: workerKey, TLSCAFile: rootFile})
	if err != nil {
		t.Fatal(err)
	}
	client := newHTTPClient(trust)
	response, err := client.Get(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	response, err = client.Get(server.URL + "/moved")
	if err != nil || response.StatusCode != http.StatusFound {
		t.Errorf("a redirect was followed: %v, %v", response, err)
	}

	if _, err := newHTTPClient(&tls.Config{RootCAs: pool}).Get(server.URL); err == nil {
		t.Error("the server accepted a client without a certificate")
	}
	if _, err := newHTTPClient(storageTLS()).Get(server.URL); err == nil {
		t.Error("the storage client trusts an unknown authority")
	}
}
