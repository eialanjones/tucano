# Attendee as its own Dockerfile builds it (BASE), adjusted to the team's server, where IPv6 addresses are given but
# nothing answers through them: Python tries them first and the robot hung for minutes before joining.
ARG BASE
FROM ${BASE}
USER root
RUN echo 'precedence ::ffff:0:0/96 100' >> /etc/gai.conf
COPY attendee.patch /tmp/attendee.patch
RUN cd /attendee && patch -p1 < /tmp/attendee.patch
USER app
# The list of internet domains it would otherwise download at every meeting.
RUN python -c "import tldextract; tldextract.extract('https://meet.google.com')"
