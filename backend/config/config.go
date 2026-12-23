package config

import (
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
	_ "time/tzdata" // Keep named game timezones available in minimal containers.

	"github.com/TakuyaYagam1/ForcAD/internal/domain"
)

// Config contains process settings. Game settings are stored in PostgreSQL
// after initialization and are changed through organizer controls.
type Config struct {
	Role                    string
	HTTPAddr                string
	HTTPMaxInflight         int
	PublicOrigin            string
	PublicOrigins           []string
	TrustedProxyCIDRs       []string
	LoginRateLimitAtProxy   bool
	MetricsAddr             string
	DatabaseURL             string
	DatabasePoolerAddr      string
	DatabaseMaxConns        int32
	DatabaseMinConns        int32
	DatabaseTimeout         time.Duration
	DatabaseRuntimeUser     string
	DatabaseRuntimePassword string
	RedisAddr               string
	RedisPassword           string
	RedisDB                 int
	NATSURL                 string
	NATSStream              string
	NATSSubject             string
	NATSConsumer            string
	NATSMaxAckPending       int
	AdminUsername           string
	AdminPassword           string
	ControlToken            string
	ConfigPath              string
	ShutdownTimeout         time.Duration
	RequestTimeout          time.Duration
	WorkerConcurrency       int
	CheckerMemoryMB         int
	CheckerOutputBytes      int
	PFRHintLimitBytes       int
	CheckerWorkflowTimeout  time.Duration
	JobGrace                time.Duration
	FlagRate                int
	FlagBurst               int
	ProxyFlagIPRequestRate  *int
}

type LookupEnv func(string) (string, bool)

const (
	maxQueueNameLength     = 128
	minControlTokenLength  = 32
	minAdminPasswordLength = 16
	maxTCPPort             = 65535
	maxDatabaseMaxConns    = 1000
	maxProxyRequestRate    = 1000000
	defaultHTTPMaxInflight = 128
	maxHTTPMaxInflight     = 4096
)

func New() (Config, error) {
	const location = "config.New"

	cfg, err := Load(os.LookupEnv)

	if err != nil {
		return cfg, fmt.Errorf("%s - load process configuration: %w", location, err)
	}

	return cfg, nil
}

func Load(lookup LookupEnv) (Config, error) {
	const location = "config.Load"

	value := func(key, fallback string) string {
		if v, ok := lookup(key); ok {
			return v
		}

		return fallback
	}

	publicOrigin, publicOrigins := loadPublicOrigins(value)

	c := Config{
		Role:                    value("FORCAD_ROLE", "api"),
		HTTPAddr:                value("HTTP_ADDR", ":5000"),
		PublicOrigin:            publicOrigin,
		PublicOrigins:           publicOrigins,
		MetricsAddr:             value("METRICS_ADDR", ":9090"),
		DatabaseURL:             value("DATABASE_URL", ""),
		DatabasePoolerAddr:      value("DATABASE_POOLER_ADDR", ""),
		DatabaseRuntimeUser:     value("FORCAD_RUNTIME_DB_USER", ""),
		DatabaseRuntimePassword: value("FORCAD_RUNTIME_DB_PASSWORD", ""),
		RedisAddr:               value("REDIS_ADDR", net.JoinHostPort(value("REDIS_HOST", "redis"), value("REDIS_PORT", "6379"))),
		RedisPassword:           value("REDIS_PASSWORD", ""),
		NATSURL:                 value("NATS_URL", ""),
		NATSStream:              value("NATS_STREAM", "FORCAD_CHECKERS"),
		NATSSubject:             value("NATS_SUBJECT", "forcad.checker.jobs"),
		NATSConsumer:            value("NATS_CONSUMER", "forcad-workers"),
		AdminUsername:           value("ADMIN_USERNAME", ""),
		AdminPassword:           value("ADMIN_PASSWORD", ""),
		ControlToken:            value("CONTROL_TOKEN", ""),
		ConfigPath:              value("FORCAD_CONFIG", "/run/forcad-config/config.yml"),
	}

	if c.DatabaseURL == "" {
		c.DatabaseURL = databaseURL(value)
	}

	if c.NATSURL == "" {
		u := url.URL{
			Scheme: "nats",
			Host:   net.JoinHostPort(value("NATS_HOST", "nats"), value("NATS_PORT", "4222")),
		}
		u.User = url.UserPassword(value("NATS_USER", "forcad"), value("NATS_PASSWORD", ""))
		c.NATSURL = u.String()
	}

	var errs []error

	limitedAtProxy, err := strconv.ParseBool(value("FORCAD_LOGIN_RATE_LIMIT_AT_PROXY", "false"))

	if err != nil {
		errs = append(errs, fmt.Errorf("%s - FORCAD_LOGIN_RATE_LIMIT_AT_PROXY must be a boolean: %w", location, err))
	}

	c.LoginRateLimitAtProxy = limitedAtProxy

	for _, cidr := range strings.Split(value("TRUSTED_PROXY_CIDRS", ""), ",") {
		if cidr = strings.TrimSpace(cidr); cidr != "" {
			c.TrustedProxyCIDRs = append(c.TrustedProxyCIDRs, cidr)
		}
	}

	integer := func(
		key string,
		fallback, minimum, maximum int,
	) int {
		v, err := strconv.Atoi(value(key, strconv.Itoa(fallback)))

		if err != nil || v < minimum || v > maximum {
			errs = append(errs, fmt.Errorf("%s - %s must be an integer between %d and %d", location, key, minimum, maximum))
		}

		return v
	}

	duration := func(key string, fallback time.Duration) time.Duration {
		v, err := time.ParseDuration(value(key, fallback.String()))

		if err != nil || v <= 0 {
			errs = append(errs, fmt.Errorf("%s - %s must be a positive duration", location, key))
		}

		return v
	}

	poolSize, poolErr := DatabasePoolSize(c.Role, lookup)
	c.DatabaseMaxConns = poolSize
	databaseMinimum := integer("DATABASE_MIN_CONNS", 0, 0, int(c.DatabaseMaxConns))

	if databaseMinimum >= 0 && databaseMinimum <= maxDatabaseMaxConns {
		c.DatabaseMinConns = int32(databaseMinimum)
	}

	httpLimit, httpErr := HTTPInflightLimit(c.Role, lookup)
	c.HTTPMaxInflight = httpLimit
	c.DatabaseTimeout = duration("DATABASE_TIMEOUT", 5*time.Second)
	c.RedisDB = integer("REDIS_DB", 0, 0, 1024)
	c.WorkerConcurrency = integer("WORKER_CONCURRENCY", 8, 1, 1024)
	c.NATSMaxAckPending = integer("NATS_MAX_ACK_PENDING", 1024, 1, 1000000)
	c.CheckerMemoryMB = integer("FORCAD_CHECKER_MEMORY_LIMIT_MB", 1024, 0, 1048576)
	c.CheckerOutputBytes = integer("FORCAD_CHECKER_OUTPUT_LIMIT_BYTES", 1<<20, 1024, 16<<20)
	c.PFRHintLimitBytes = integer("FORCAD_PFR_HINT_LIMIT_BYTES", domain.DefaultPFRHintLimitBytes, 1, 2<<20)
	c.CheckerWorkflowTimeout = duration("CHECKER_WORKFLOW_TIMEOUT", 30*time.Minute)
	c.JobGrace = duration("CHECKER_JOB_GRACE", 30*time.Second)
	c.ShutdownTimeout = duration("SHUTDOWN_TIMEOUT", 30*time.Second)
	c.RequestTimeout = duration("REQUEST_TIMEOUT", 10*time.Second)
	c.FlagRate = integer("FLAG_RATE", 200, 1, 1000000)
	c.FlagBurst = integer("FLAG_BURST", 500, 1, 1000000)

	var ipRateErr error

	c.ProxyFlagIPRequestRate, ipRateErr = proxyRequestRate(lookup, "FORCAD_FLAGS_IP_RPS")
	errs = append(errs, poolErr, httpErr, ipRateErr, c.Validate())
	errs = append(errs, c.configurePooler())
	errs = append(errs, validateDatabaseTLS(c.DatabaseURL, value("FORCAD_DATABASE_REQUIRE_TLS", "0")))

	if err := errors.Join(errs...); err != nil {
		return c, fmt.Errorf("%s - validate process configuration: %w", location, err)
	}

	return c, nil
}

func proxyRequestRate(lookup LookupEnv, key string) (*int, error) {
	const location = "config.proxyRequestRate"

	raw, _ := lookup(key)
	raw = strings.TrimSpace(raw)

	if raw == "" {
		return nil, nil
	}

	value, err := strconv.Atoi(raw)

	if err != nil || value < 1 || value > maxProxyRequestRate {
		return nil, fmt.Errorf("%s - %s must be an integer between 1 and %d", location, key, maxProxyRequestRate)
	}

	return &value, nil
}

func (c *Config) configurePooler() error {
	const location = "config.Config.configurePooler"

	if c.DatabasePoolerAddr == "" {
		return nil
	}

	if err := c.usePooler(); err != nil {
		return fmt.Errorf("%s - apply transaction pooler endpoint: %w", location, err)
	}

	return nil
}

func databaseURL(value func(string, string) string) string {
	u := url.URL{
		Scheme: "postgres",
		Host:   net.JoinHostPort(value("POSTGRES_HOST", "postgres"), value("POSTGRES_PORT", "5432")),
		Path:   "/" + value("POSTGRES_DB", "forcad"),
	}
	u.User = url.UserPassword(value("POSTGRES_USER", "forcad"), value("POSTGRES_PASSWORD", ""))
	q := u.Query()
	q.Set("sslmode", value("POSTGRES_SSLMODE", "prefer"))

	if root := value("POSTGRES_SSLROOTCERT", ""); root != "" {
		q.Set("sslrootcert", root)
	}

	u.RawQuery = q.Encode()
	return u.String()
}

func validateDatabaseTLS(raw, required string) error {
	const location = "config.validateDatabaseTLS"

	if required == "0" {
		return nil
	}

	if required != "1" {
		return fmt.Errorf("%s - FORCAD_DATABASE_REQUIRE_TLS must be 0 or 1", location)
	}

	address, err := url.Parse(raw)

	if err != nil || address.Query().Get("sslmode") != "verify-full" || address.Query().Get("sslrootcert") == "" {
		return fmt.Errorf("%s - verified database TLS requires sslmode=verify-full and an explicit sslrootcert", location)
	}

	return nil
}

func defaultDatabaseMaxConns(role string) int32 {
	switch role {
	case "worker":
		return 4
	case "ticker":
		return 8
	default:
		return 16
	}
}

func DatabasePoolSize(role string, lookup LookupEnv) (int32, error) {
	const location = "config.DatabasePoolSize"

	for _, key := range []string{"FORCAD_" + strings.ToUpper(role) + "_DATABASE_MAX_CONNS", "DATABASE_MAX_CONNS"} {
		if raw, ok := lookup(key); ok {
			size, err := strconv.ParseInt(raw, 10, 32)

			if err != nil || size < 1 || size > maxDatabaseMaxConns {
				return 0, fmt.Errorf("%s - %s must be an integer between 1 and %d", location, key, maxDatabaseMaxConns)
			}

			return int32(size), nil
		}
	}

	return defaultDatabaseMaxConns(role), nil
}

func HTTPInflightLimit(role string, lookup LookupEnv) (int, error) {
	const location = "config.HTTPInflightLimit"

	for _, key := range []string{"FORCAD_" + strings.ToUpper(role) + "_HTTP_MAX_INFLIGHT", "HTTP_MAX_INFLIGHT"} {
		if raw, ok := lookup(key); ok {
			limit, err := strconv.Atoi(raw)

			if err != nil || limit < 1 || limit > maxHTTPMaxInflight {
				return 0, fmt.Errorf("%s - %s must be an integer between 1 and %d", location, key, maxHTTPMaxInflight)
			}

			return limit, nil
		}
	}

	return defaultHTTPMaxInflight, nil
}

func (c *Config) usePooler() error {
	const location = "config.Config.usePooler"

	host, port, err := net.SplitHostPort(c.DatabasePoolerAddr)
	n, numberErr := strconv.Atoi(port)

	if err != nil || host == "" || numberErr != nil || n < 1 || n > maxTCPPort {
		return fmt.Errorf("%s - DATABASE_POOLER_ADDR must contain a host and port", location)
	}

	address, err := url.Parse(c.DatabaseURL)

	if err != nil {
		return fmt.Errorf("%s - invalid PostgreSQL connection settings", location)
	}

	role := c.Role

	if role == "all" {
		role = "api"
	}

	address.Host, address.Path = c.DatabasePoolerAddr, "/forcad_"+role
	c.DatabaseURL = address.String()
	return nil
}

func (c Config) Validate() error {
	const location = "config.Config.Validate"

	for _, validate := range []func() error{c.validateQueue, c.validateHTTP, c.validateRole, c.validateEndpoints, c.validateAdmin} {
		if err := validate(); err != nil {
			return fmt.Errorf("%s - validate process settings: %w", location, err)
		}
	}

	return nil
}

func (c Config) validateQueue() error {
	const location = "config.Config.validateQueue"

	if c.NATSMaxAckPending < 1 || c.NATSMaxAckPending > 1000000 {
		return fmt.Errorf("%s - NATS_MAX_ACK_PENDING must be between 1 and 1000000", location)
	}

	for _, item := range []struct {
		key, value string
	}{
		{"NATS_STREAM", c.NATSStream}, {"NATS_CONSUMER", c.NATSConsumer}, {"NATS_SUBJECT", c.NATSSubject},
	} {
		if len(item.value) == 0 || len(item.value) > maxQueueNameLength {
			return fmt.Errorf("%s - %s must contain 1 to 128 characters", location, item.key)
		}

		for _, char := range item.value {
			if !validQueueCharacter(char) || (char == '.' && item.key != "NATS_SUBJECT") {
				return fmt.Errorf("%s - %s contains an unsupported character", location, item.key)
			}
		}
	}

	if strings.HasPrefix(c.NATSSubject, ".") || strings.HasSuffix(c.NATSSubject, ".") || strings.Contains(c.NATSSubject, "..") {
		return fmt.Errorf("%s - NATS_SUBJECT must contain nonempty subject tokens", location)
	}

	return nil
}

func validQueueCharacter(char rune) bool {
	return char >= 'a' && char <= 'z' || char >= 'A' && char <= 'Z' ||
		char >= '0' && char <= '9' || char == '.' || char == '_' || char == '-'
}

func (c Config) validateHTTP() error {
	const location = "config.Config.validateHTTP"

	if c.ControlToken != "" && len(c.ControlToken) < minControlTokenLength {
		return fmt.Errorf("%s - CONTROL_TOKEN must contain at least 32 characters", location)
	}

	for _, cidr := range c.TrustedProxyCIDRs {
		if _, _, err := net.ParseCIDR(cidr); err != nil {
			return fmt.Errorf("%s - TRUSTED_PROXY_CIDRS must contain comma-separated CIDR networks", location)
		}
	}

	if c.PublicOrigin != "" {
		if err := validateOrigin(c.PublicOrigin, "PUBLIC_ORIGIN", location); err != nil {
			return err
		}
	}

	for _, origin := range c.PublicOrigins {
		if err := validateOrigin(origin, "PUBLIC_ORIGINS", location); err != nil {
			return err
		}
	}

	return nil
}

func validateOrigin(value, name, location string) error {
	parsed, err := url.Parse(value)

	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") ||
		parsed.Host == "" || parsed.User != nil || parsed.RawQuery != "" ||
		parsed.Fragment != "" || parsed.Path != "" {
		return fmt.Errorf("%s - %s must be an HTTP or HTTPS origin without a path", location, name)
	}

	return nil
}

func loadPublicOrigins(value func(string, string) string) (string, []string) {
	publicOrigin := strings.TrimRight(value("PUBLIC_ORIGIN", ""), "/")
	publicOrigins := parseOrigins(value("PUBLIC_ORIGINS", ""))

	if len(publicOrigins) == 0 && publicOrigin != "" {
		publicOrigins = []string{publicOrigin}
	}

	return publicOrigin, publicOrigins
}

func parseOrigins(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}

	raw = strings.ReplaceAll(raw, "\r", "\n")
	origins := []string{}

	for _, line := range strings.Split(raw, "\n") {
		for _, value := range strings.Split(line, ",") {
			origins = append(origins, strings.TrimRight(strings.TrimSpace(value), "/"))
		}
	}

	return origins
}

func (c Config) validateRole() error {
	const location = "config.Config.validateRole"

	switch c.Role {
	case "api", "receiver", "worker", "ticker", "all":
	default:
		return fmt.Errorf("%s - FORCAD_ROLE must be api, receiver, worker, ticker, or all", location)
	}

	return nil
}

func (c Config) validateEndpoints() error {
	const location = "config.Config.validateEndpoints"

	for _, addr := range []string{c.HTTPAddr, c.MetricsAddr, c.RedisAddr} {
		_, port, err := net.SplitHostPort(addr)

		if err != nil {
			return fmt.Errorf("%s - listener and Redis addresses must contain a host and port", location)
		}

		n, err := strconv.Atoi(port)

		if err != nil || n < 0 || n > maxTCPPort {
			return fmt.Errorf("%s - invalid port in process configuration", location)
		}
	}

	db, err := url.Parse(c.DatabaseURL)

	if err != nil || (db.Scheme != "postgres" && db.Scheme != "postgresql") || db.Hostname() == "" {
		return fmt.Errorf("%s - DATABASE_URL must be a PostgreSQL URL", location)
	}

	if err := validateNATSEndpoint(c.NATSURL); err != nil {
		return fmt.Errorf("%s - validate NATS endpoint: %w", location, err)
	}

	return nil
}

func validateNATSEndpoint(raw string) error {
	const location = "config.validateNATSEndpoint"

	broker, err := url.Parse(raw)

	if err != nil || (broker.Scheme != "nats" && broker.Scheme != "tls") || broker.Hostname() == "" || broker.Path != "" || broker.RawQuery != "" || broker.Fragment != "" {
		return fmt.Errorf("%s - NATS_URL must be a NATS or TLS URL without a path", location)
	}

	if port := broker.Port(); port != "" {
		n, err := strconv.Atoi(port)

		if err != nil || n < 1 || n > maxTCPPort {
			return fmt.Errorf("%s - NATS_URL contains an invalid port", location)
		}
	}

	return nil
}

func (c Config) validateAdmin() error {
	const location = "config.Config.validateAdmin"

	if (c.Role == "api" || c.Role == "all") && (strings.TrimSpace(c.AdminUsername) == "" || len(c.AdminPassword) < minAdminPasswordLength) {
		return fmt.Errorf("%s - ADMIN_USERNAME and ADMIN_PASSWORD (at least 16 characters) are required for the admin API", location)
	}

	return nil
}
