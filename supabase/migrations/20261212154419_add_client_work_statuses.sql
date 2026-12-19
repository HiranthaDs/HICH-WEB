alter type public.client_status add value if not exists 'pending';
alter type public.client_status add value if not exists 'completed';
alter type public.client_status add value if not exists 'cancelled';
