#!/usr/bin/env bash
# Installs or updates Attendee on the team's server. Run as root, with both images already built:
#   docker build -t attendee:<commit> /opt/attendee
#   docker build -t attendee:<commit>-<n> --build-arg BASE=attendee:<commit> -f attendee.Dockerfile .
#   attendee-setup.sh attendee:<commit>-<n>
# Safe to run again: secrets are made once and kept. No secret is ever printed.
set -euo pipefail
umask 077
IMAGE="${1:?image, such as attendee:c734abe2}"
RUN=/opt/attendee-run
HERE="$(cd "$(dirname "$0")" && pwd)"
docker image inspect "$IMAGE" >/dev/null
mkdir -p "$RUN" /etc/tucano
# The robots run the code in /opt/attendee, not the image's: our changes (captions while people speak, no secret address
# in the logs) go there too.
(umask 022; git -C /opt/attendee apply --check -R "$HERE/attendee.patch" 2>/dev/null || git -C /opt/attendee apply "$HERE/attendee.patch")
[ "$HERE" = "$RUN" ] || cp "$HERE/attendee.compose.yaml" "$RUN/compose.yaml"
cd "$RUN"
rand() { openssl rand -hex 32; }

[ -f .env ] || printf 'POSTGRES_PASSWORD=%s\nREDIS_PASSWORD=%s\n' "$(rand)" "$(rand)" > .env
sed -i '/^ATTENDEE_IMAGE=/d;/^DOCKER_GID=/d' .env
printf 'ATTENDEE_IMAGE=%s\nDOCKER_GID=%s\n' "$IMAGE" "$(stat -c %g /var/run/docker.sock)" >> .env
set -a; . ./.env; set +a

if [ ! -f attendee.env ]; then
  FERNET="$(openssl rand -base64 32 | tr '+/' '-_')"
  cat > attendee.env <<ENV
DJANGO_SETTINGS_MODULE=attendee.settings.production
DJANGO_SECRET_KEY=$(rand)
CREDENTIALS_ENCRYPTION_KEY=$FERNET
DATABASE_URL=postgresql://attendee:$POSTGRES_PASSWORD@127.0.0.1:5433/attendee
POSTGRES_SSL_REQUIRE=false
REDIS_URL=redis://:$REDIS_PASSWORD@127.0.0.1:6380/0
SITE_DOMAIN=127.0.0.1:8011
ALLOWED_HOSTS=127.0.0.1,localhost
DJANGO_SSL_REQUIRE=false
DISABLE_EMAIL=true
DISABLE_SIGNUP=true
REQUIRE_HTTPS_WEBHOOKS=false
DELIVER_WEBHOOK_REQUEST_TIMEOUT=5
MAX_WEBHOOK_DELIVERY_ATTEMPTS=8
MASK_TRANSCRIPT_IN_LOGS=true
ENABLE_CHROME_SANDBOX=false
ENABLE_VOICE_AGENTS=true
ENABLE_WAITING_ROOM_STATE_FOR_WEB_BOTS=true
VOICE_AGENT_URL_PREFIX_ALLOWLIST=https://agents.mentorfy.io/meet/stage/
LAUNCH_BOT_METHOD=docker-compose-multi-host
BOT_HOST_CODE_PATH=/opt/attendee
BOT_MAX_SIMULTANEOUS_BOTS=1
BOT_MEMORY_LIMIT=3g
BOT_CPU_QUOTA=200000
BOT_MAX_EXECUTION_SECONDS=10800
AWS_DEFAULT_REGION=us-east-1
AWS_RECORDING_STORAGE_BUCKET_NAME=unused
AWS_ACCESS_KEY_ID=unused
AWS_SECRET_ACCESS_KEY=unused
AWS_ENDPOINT_URL=http://127.0.0.1:9
ENV
fi
sed -i '/^BOT_CONTAINER_IMAGE=/d' attendee.env
echo "BOT_CONTAINER_IMAGE=$IMAGE" >> attendee.env

# cloud-init writes /etc/hosts again from its template at each start, so the name goes in both.
for f in /etc/hosts /etc/cloud/templates/hosts.debian.tmpl; do
  [ -f "$f" ] && ! grep -q attendee-webpage-streamer-local "$f" && echo '127.0.0.2 attendee-webpage-streamer-local' >> "$f"
done

if [ ! -f /etc/tucano/meet-bridge.env ]; then
  printf 'MEET_BRIDGE_SECRET=%s\nMEET_HOOK_SECRET=%s\n' "$(rand)" "$(rand)" > /etc/tucano/meet-bridge.env
fi
. /etc/tucano/meet-bridge.env

docker compose up -d postgres redis --wait
docker compose run --rm --no-deps app python manage.py migrate --noinput | tail -1

# The project, its key and where its events go. The key is only ever shown at its creation, so it goes straight to a file.
if [ ! -f /etc/tucano/meet.env ]; then
  export HOOK="http://127.0.0.1:7341/hook/$MEET_HOOK_SECRET"
  KEY="$(docker compose run --rm --no-deps -T -e HOOK app python manage.py shell 2>/dev/null <<'PY' | sed -n 's/^KEY=//p'
import os
from accounts.models import User
from bots.models import ApiKey, WebhookSecret, WebhookSubscription, WebhookTriggerTypes as T
u = User.objects.filter(email="tucano@localhost").first()
if not u:
    u = User(email="tucano@localhost"); u.set_unusable_password(); u.save()
p = u.organization.projects.first()
if not p.webhook_secrets.exists(): WebhookSecret.objects.create(project=p)
triggers = [T.BOT_STATE_CHANGE, T.TRANSCRIPT_UPDATE, T.CHAT_MESSAGES_UPDATE, T.PARTICIPANT_EVENTS_JOIN_LEAVE, T.PARTICIPANT_EVENTS_SPEECH_START_STOP, T.PARTICIPANT_EVENTS_SCREENSHARE_START_STOP]
WebhookSubscription.objects.update_or_create(project=p, bot=None, defaults={"url": os.environ["HOOK"], "triggers": [int(t) for t in triggers], "is_active": True})
print("KEY=" + ApiKey.create(p, "tucano", u)[1])
PY
)"
  [ -n "$KEY" ] || { echo 'the key was not made' >&2; exit 1; }
  printf 'ATTENDEE_URL=http://127.0.0.1:8011\nATTENDEE_KEY=%s\nMEET_BRIDGE_SECRET=%s\n' "$KEY" "$MEET_BRIDGE_SECRET" > /etc/tucano/meet.env
fi

docker compose up -d --remove-orphans
docker compose ps --format '{{.Service}} {{.Status}}'
