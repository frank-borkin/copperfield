# Automated Games Master image. Build with the agm/ directory as the context:
#   docker build -t frankborkin/copperfield-agm agm
# It is separate from the server image, so agm/ dependencies stay out of it.
FROM node:24 AS build
WORKDIR /usr/src/app/agm
COPY package.json package-lock.json ./
# sharp (libvips) and onnxruntime-node ship prebuilt native binaries. The build stage and the
# runtime stage are both Debian glibc, so the linux-glibc builds installed here load in distroless.
# The target platform is passed explicitly so a cross-build (for example buildx for arm64)
# fetches the matching optional packages instead of the build host's.
ARG TARGETARCH
RUN case "${TARGETARCH:-amd64}" in arm64) CPU=arm64;; *) CPU=x64;; esac \
    && npm ci --omit=dev --os=linux --libc=glibc --cpu="$CPU" \
    && mkdir -p /opt/agm/models
COPY . .

FROM gcr.io/distroless/nodejs24-debian13
WORKDIR /usr/src/app/agm
# AGM_SHARED_SECRET and CLOUD_MODEL_API_KEY / LOCAL_MODEL_API_KEY are supplied at run time.
# State (decision log, frames) goes to a mounted volume, not the image.
ENV NODE_ENV=production \
    AGM_DB=/data/agm.db \
    AGM_FRAMES_DIR=/data/agm-frames
COPY --from=build /usr/src/app/agm /usr/src/app/agm
# Pose model location. Weights are not in the image (licensing, size) and are never downloaded.
# Mount the model files read-only here and point poseEstimator.options.modelPath at them, for
# example /opt/agm/models/movenet-multipose.onnx.
COPY --from=build /opt/agm/models /opt/agm/models
# ffmpeg for RTSP frame sampling and gesture frames. Distroless has no package manager, so copy a
# static, multi-arch build onto PATH. The code spawns plain `ffmpeg`.
COPY --from=mwader/static-ffmpeg:7.1 /ffmpeg /usr/local/bin/ffmpeg
# Calibration_Tool port (calibrationTool.port). Publish it to the venue network only.
EXPOSE 3103
# A configuration refusal exits with code 78; the orchestrator must not restart on it.
CMD [ "/usr/src/app/agm/index.js" ]
