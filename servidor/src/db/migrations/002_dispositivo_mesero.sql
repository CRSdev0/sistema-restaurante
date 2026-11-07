-- Un teléfono puede identificarse como un mesero concreto sin pedir su PIN.
ALTER TABLE devices ADD COLUMN waiter_user_id INTEGER REFERENCES users(id);
