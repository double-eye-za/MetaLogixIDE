-- MetaProject moved to https://metaproject.co.za on 2 January 2027. The three addresses it had
-- before only forward there. Exactly these change, with or without a slash at the end; a server
-- somebody typed in stays. This runs once, so whoever returns to an earlier address keeps it.

-- A remembered sign-in counts only for the stored address, so it has to move along, and before
-- that address does: afterwards nothing tells anymore whether it counted.
UPDATE settings
   SET value = json_set(value, '$.origin', 'https://metaproject.co.za')
 WHERE key = 'metaproject_restore_grant_v1'
   -- What can't be read stays as it is. Only CASE keeps SQLite from looking into it.
   AND CASE WHEN json_valid(value) THEN
         json_extract(value, '$.origin') IN (
           'https://projects.metalogix.solutions',
           'https://project.metalogix.solutions',
           'https://pm.metalogix.solutions')
         AND EXISTS (
           SELECT 1 FROM settings AS address
            WHERE address.key = 'metaproject_base_url'
              AND address.value IN (
                    '"' || json_extract(settings.value, '$.origin') || '"',
                    '"' || json_extract(settings.value, '$.origin') || '/"'))
       END;

UPDATE settings
   SET value = '"https://metaproject.co.za"'
 WHERE key = 'metaproject_base_url'
   AND value IN (
         '"https://projects.metalogix.solutions"', '"https://projects.metalogix.solutions/"',
         '"https://project.metalogix.solutions"',  '"https://project.metalogix.solutions/"',
         '"https://pm.metalogix.solutions"',       '"https://pm.metalogix.solutions/"');
