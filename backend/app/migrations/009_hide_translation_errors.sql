-- Failed pages stored the raw exception text, which reached the reader (provider messages, request ids,
-- authentication detail). app/translation/pipeline.py now stores a plain message; clear the old ones so
-- nothing already in the database is still shown. The detail stays in server_errors.
UPDATE pages
   SET error = 'Translation is temporarily unavailable. Please try again in a moment.'
 WHERE status = 'failed' AND error IS NOT NULL;
