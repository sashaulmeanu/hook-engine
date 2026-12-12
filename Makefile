# Convenience wrapper: every target is forwarded to backend/Makefile.
TARGETS := setup fetch ingest features train backtest warm serve offline refresh test-vote ugc markets

.PHONY: $(TARGETS)
$(TARGETS):
	$(MAKE) -C backend $@
