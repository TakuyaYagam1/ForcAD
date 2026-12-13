# Backend architecture

Clean Architecture (Hexagonal Monolith)

## Request flow

`HTTP router -> v1 handler -> usecase -> outbound port -> adapter`

- **Handler** parses HTTP requests and builds API responses
- **Usecase** implements application and access-control logic
- **Domain** defines entities, invariants, value types, and errors
- **Port** defines storage and external-service interfaces
- **Adapter** integrates PostgreSQL, filesystem storage, Unix sockets, and HTTP
