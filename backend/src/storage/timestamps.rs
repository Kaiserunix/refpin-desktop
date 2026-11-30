use serde_json::Value;

pub(crate) fn legacy_timestamps(payload: &str) -> (i64, i64) {
    let Ok(value) = serde_json::from_str::<Value>(payload) else {
        return (0, 0);
    };
    let field = |camel: &str, snake: &str| {
        value
            .get(camel)
            .filter(|v| !v.is_null())
            .or_else(|| value.get(snake))
            .map(parse_timestamp)
            .filter(|t| *t != i64::MIN)
    };
    let created = field("createdAt", "created_at");
    let updated = field("updatedAt", "updated_at").or(created).unwrap_or(0);
    (created.unwrap_or(updated), updated)
}

fn parse_timestamp(value: &Value) -> i64 {
    match value {
        Value::Number(number) => number
            .as_i64()
            .map(normalize_epoch)
            .or_else(|| number.as_f64().map(|value| normalize_epoch(value as i64)))
            .unwrap_or(i64::MIN),
        Value::String(value) => value
            .parse::<i64>()
            .map(normalize_epoch)
            .ok()
            .or_else(|| parse_rfc3339_millis(value))
            .unwrap_or(i64::MIN),
        _ => i64::MIN,
    }
}

fn normalize_epoch(value: i64) -> i64 {
    if value.unsigned_abs() < 100_000_000_000 {
        value.saturating_mul(1_000)
    } else {
        value
    }
}

fn parse_rfc3339_millis(value: &str) -> Option<i64> {
    let (date, rest) = value.split_once('T').or_else(|| value.split_once('t'))?;
    let mut date_parts = date.split('-');
    let year = date_parts.next()?.parse::<i32>().ok()?;
    let month = date_parts.next()?.parse::<u32>().ok()?;
    let day = date_parts.next()?.parse::<u32>().ok()?;
    if date_parts.next().is_some() || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let (time, offset_seconds) = if let Some(time) = rest.strip_suffix(['Z', 'z']) {
        (time, 0_i64)
    } else {
        let offset_index = rest.rfind(['+', '-'])?;
        let (time, offset) = rest.split_at(offset_index);
        let sign = if offset.starts_with('-') {
            -1_i64
        } else {
            1_i64
        };
        let mut parts = offset[1..].split(':');
        let hours = parts.next()?.parse::<u32>().ok()?;
        let minutes = parts.next()?.parse::<u32>().ok()?;
        if parts.next().is_some() || hours > 23 || minutes > 59 {
            return None;
        }
        (
            time,
            sign * (i64::from(hours) * 3_600 + i64::from(minutes) * 60),
        )
    };
    let mut time_parts = time.split(':');
    let hour = time_parts.next()?.parse::<u32>().ok()?;
    let minute = time_parts.next()?.parse::<u32>().ok()?;
    let seconds = time_parts.next()?;
    if time_parts.next().is_some() || hour > 23 || minute > 59 {
        return None;
    }
    let (second_text, fraction) = seconds.split_once('.').unwrap_or((seconds, ""));
    let second = second_text.parse::<u32>().ok()?;
    if second > 60 || !fraction.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let millis = fraction
        .bytes()
        .take(3)
        .fold(0_i64, |value, digit| value * 10 + i64::from(digit - b'0'))
        * match fraction.len().min(3) {
            0 => 1,
            1 => 100,
            2 => 10,
            _ => 1,
        };
    let days = days_from_civil(year, month, day)?;
    Some(
        (days * 86_400 + i64::from(hour) * 3_600 + i64::from(minute) * 60 + i64::from(second)
            - offset_seconds)
            .saturating_mul(1_000)
            .saturating_add(millis),
    )
}

fn days_from_civil(year: i32, month: u32, day: u32) -> Option<i64> {
    let year = i64::from(year) - i64::from(month <= 2);
    let era = if year >= 0 { year } else { year - 399 } / 400;
    let year_of_era = year - era * 400;
    let shifted_month = i64::from(month) + if month > 2 { -3 } else { 9 };
    let day_of_year = (153 * shifted_month + 2) / 5 + i64::from(day) - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    let days = era * 146_097 + day_of_era - 719_468;
    let (check_year, check_month, check_day) = civil_from_days(days);
    (check_year == year + i64::from(month <= 2) && check_month == month && check_day == day)
        .then_some(days)
}

fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let day_of_era = z - era * 146_097;
    let year_of_era =
        (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let mut year = year_of_era + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_prime = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_prime + 2) / 5 + 1;
    let month = month_prime + if month_prime < 10 { 3 } else { -9 };
    year += i64::from(month <= 2);
    (year, month as u32, day as u32)
}
