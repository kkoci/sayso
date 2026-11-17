# dstack guest-agent simulator serving the v1 guest API, built from source.
# Source: github.com/Dstack-TEE/dstack tag v0.6.4 = commit bb800914f9578ce772917909d2218ff5ae39d1f3
# (sdk/simulator/build.sh builds the same package). Local development only: the simulator's keys
# and attestation are fake and must never go on a real account.
FROM rust:1-bookworm@sha256:ade39a710ef85f3506cffcfec3e8a24ba090badef1dff2fb798f71d878833fea AS build
ARG DSTACK_COMMIT=bb800914f9578ce772917909d2218ff5ae39d1f3
RUN apt-get update && apt-get install -y --no-install-recommends protobuf-compiler clang libclang-dev cmake pkg-config libssl-dev git \
 && rm -rf /var/lib/apt/lists/*
RUN git init /src && cd /src && git remote add origin https://github.com/Dstack-TEE/dstack \
 && git fetch --depth 1 origin "$DSTACK_COMMIT" && git checkout FETCH_HEAD
WORKDIR /src
RUN --mount=type=cache,target=/usr/local/cargo/registry --mount=type=cache,target=/src/dstack/target \
    cargo build --manifest-path dstack/Cargo.toml --locked --release -p dstack-guest-agent-simulator \
 && cp dstack/target/release/dstack-simulator /dstack-simulator

FROM debian:bookworm-slim@sha256:734a72b3d6142a71993b4bc580ca01d8ca687f77a2c422d96a961d3376b179bc
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /sim
COPY --from=build /dstack-simulator /usr/local/bin/dstack-simulator
COPY --from=build /src/sdk/simulator/app-compose.json /src/sdk/simulator/appkeys.json /src/sdk/simulator/attestation.bin /src/sdk/simulator/sys-config.json /sim/
COPY dstack.toml /sim/dstack.toml
# The internal socket goes in /var/run/dstack so a named volume can share it with the enforcer only.
VOLUME ["/var/run/dstack"]
CMD ["dstack-simulator", "-c", "/sim/dstack.toml"]
